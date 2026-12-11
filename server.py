#!/usr/bin/env python3
"""Phase-1 viewer server (stdlib only). Serves UI + index + tile files."""
import gzip
import http.server
import json
import subprocess
import os
import re
import shutil
import sys
import time
import urllib.parse
import uuid
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.environ.get("DND_BASE") or os.path.expanduser("~/Dungeons&Dragons")
INDEX = os.path.join(HERE, "index.json")
# roots are auto-discovered from the filesystem (see scan.discover_roots)
sys.path.insert(0, HERE)
import scan  # noqa: E402
import ai  # noqa: E402  (AI tile generation, drives the mcp package)


def refresh_roots():
    global ROOTS, TILES
    ROOTS = {r: os.path.realpath(os.path.join(BASE_DIR, r)) for r in scan.discover_roots()}
    TILES = ROOTS.get("tiles", os.path.realpath(os.path.join(BASE_DIR, "tiles")))


def library_present():
    """True when at least one model root exists under BASE_DIR."""
    return os.path.isdir(TILES) or any(os.path.isdir(os.path.join(BASE_DIR, r))
                                       for r in ("miniatures", "scatter", "buildings"))


def rebuild_index():
    if not library_present():
        return False              # nothing to scan (e.g. hosted without a library)
    scan.main(INDEX)
    refresh_roots()
    return True


ROOTS, TILES = {}, os.path.join(BASE_DIR, "tiles")
refresh_roots()
# Heroku (and most PaaS) inject PORT and require binding 0.0.0.0; locally the
# argument still wins, defaulting to 8099 on loopback.
ARG_PORT = sys.argv[1] if len(sys.argv) > 1 else None      # explicit wins locally
PORT = int(ARG_PORT or os.environ.get("PORT") or 8099)
HOST = os.environ.get("HOST") or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
CUSTOM = os.path.realpath(os.path.join(BASE_DIR, "custom"))
os.makedirs(CUSTOM, exist_ok=True)
CID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
INV = os.path.join(HERE, "inventory.json")
SCALES = os.path.join(HERE, "scales.json")
SPELLS = os.path.join(HERE, "spells.json")     # SRD spell list, generated once
SAMPLE = os.path.join(HERE, "sample")           # five placeholder pieces for demos
_sample_index = None
SETTINGS = os.path.join(HERE, "settings.json")

# an OpenAI-compatible endpoint; the key never leaves the machine
# OpenCode Console serves OpenAI-compatible chat completions here; its model
# list lives one level up (without the /openai segment).
DEFAULT_BASE = "https://opencode.ai/inference/go/v1"
UA = "dnd-editor/1.0 (+local)"


def _load_settings():
    try:
        with open(SETTINGS) as fh:
            d = json.load(fh)
        if isinstance(d, dict):
            model = str(d.get("model") or "")
            return {
                "baseUrl": str(d.get("baseUrl") or DEFAULT_BASE),
                "modelTile": str(d.get("modelTile") or model or ""),
                "modelDungeon": str(d.get("modelDungeon") or model or ""),
                "apiKey": str(d.get("apiKey") or ""),
            }
    except (OSError, ValueError):
        pass
    return {"baseUrl": DEFAULT_BASE, "modelTile": "", "modelDungeon": "", "apiKey": ""}


def _save_settings(d):
    payload = {
        "baseUrl": str(d.get("baseUrl") or DEFAULT_BASE).rstrip("/"),
        "modelTile": str(d.get("modelTile") or ""),
        "modelDungeon": str(d.get("modelDungeon") or ""),
        "apiKey": str(d.get("apiKey") or ""),
    }
    tmp = SETTINGS + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(payload, fh)
    os.chmod(tmp, 0o600)
    os.replace(tmp, SETTINGS)
    return payload


def _settings_public():
    """What the browser is allowed to see: never the key itself."""
    st = _load_settings()
    key = st["apiKey"]
    return {
        "baseUrl": st["baseUrl"],
        "modelTile": st["modelTile"],
        "modelDungeon": st["modelDungeon"],
        "hasKey": bool(key),
        "keyTail": key[-4:] if key else "",
    }


def _model_urls(base):
    """Where the model list lives for a given chat base URL, best guess first."""
    base = base.rstrip("/")
    urls = [base + "/models"]
    # OpenCode: chat at .../inference/openai/v1, models at .../inference/v1
    if "/openai/" in base:
        urls.append(base.replace("/openai/", "/", 1) + "/models")
    if base.endswith("/openai"):
        urls.append(base[: -len("/openai")] + "/models")
    seen, out = set(), []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


CONSOLE_MODELS = "https://opencode.ai/console/api/v1/models"


def _opencode_go_models(key):
    """The Go-tier model ids, straight from the Console's plan listing."""
    req = urllib.request.Request(CONSOLE_MODELS, headers={
        "Authorization": "Bearer " + key,
        "Accept": "application/json",
        "User-Agent": UA,
    })
    with urllib.request.urlopen(req, timeout=25) as r:
        data = json.loads(r.read())
    plan = data.get("opencode-go") or {}
    models = plan.get("models") or {}
    rows = list(models.values()) if isinstance(models, dict) else models
    out = set()
    for m in rows:
        if not isinstance(m, dict):
            continue
        mid = str(m.get("id") or "")
        if not mid:
            continue
        if (m.get("type") or "chat") != "chat":
            continue                      # skip embeddings and classifiers
        if "embed" in mid.lower():
            continue
        out.add(mid)
    return sorted(out)


def _provider_models(st):
    """GET the provider's model list with the stored key.

    On OpenCode only the *Go* plan models are listed, because the free tier
    refuses third-party clients with HTTP 403 and a list full of unusable ids is
    just noise.
    """
    base = (st.get("baseUrl") or DEFAULT_BASE).rstrip("/")
    key = st.get("apiKey") or ""
    if not key:
        raise ValueError("no api key saved")
    if "opencode.ai" in base:
        try:
            go = _opencode_go_models(key)
            if go:
                return go
        except Exception:
            pass          # fall through to the generic /models probe
    last = ""
    for url in _model_urls(base):
        req = urllib.request.Request(url, headers={
            "Authorization": "Bearer " + key,
            "Accept": "application/json",
            "User-Agent": UA,
        })
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as exc:
            body = ""
            try:
                body = exc.read().decode("utf-8", "ignore").strip()[:200]
            except Exception:
                pass
            last = "%s -> HTTP %s %s%s" % (url, exc.code, exc.reason,
                                           (": " + body) if body else "")
            continue
        except Exception as exc:
            last = "%s -> %s" % (url, exc)
            continue
        items = data.get("data") if isinstance(data, dict) else None
        if not isinstance(items, list):
            last = "%s -> unexpected response" % url
            continue
        out = sorted({str(it["id"]) for it in items
                      if isinstance(it, dict) and it.get("id")})
        if out:
            return out
        last = "%s -> empty list" % url
    raise ValueError(last or "could not list models")
DD = os.path.join(BASE_DIR, "dungeons")
os.makedirs(DD, exist_ok=True)


def _load_custom(cid):
    p = os.path.join(CUSTOM, cid, "tile.json")
    try:
        with open(p) as fh:
            d = json.load(fh)
        if isinstance(d, dict) and isinstance(d.get("parts"), list):
            return d
    except (OSError, ValueError):
        pass
    return None

def _load_inv():
    try:
        with open(INV) as fh:
            d = json.load(fh)
        if isinstance(d, dict):
            return {k: v for k, v in d.items()
                    if isinstance(k, str) and isinstance(v, int) and v > 0}
    except (OSError, ValueError):
        pass
    return {}


def _save_inv(inv):
    tmp = INV + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(inv, fh)
    os.replace(tmp, INV)
# ---------- item library (the Items tab) --------------------------------
# Categories and their attributes live here so the browser renders its form
# from the same schema the validator checks against.
ITEMS = os.path.join(HERE, "items.json")
ITEM_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
RARITY = ["common", "uncommon", "rare", "very rare", "legendary", "artifact"]
DMG_TYPE = ["slashing", "piercing", "bludgeoning", "fire", "cold", "acid",
            "lightning", "poison", "necrotic", "radiant", "force", "psychic", "thunder"]
ITEM_SCHEMA = [
    {"cat": "Weapon", "fields": [
        {"key": "dmg", "label": "damage", "ph": "1d8"},
        {"key": "dmgType", "label": "damage type", "type": "select", "options": DMG_TYPE},
        {"key": "props", "label": "properties", "ph": "finesse, versatile (1d10)"},
        {"key": "range", "label": "range", "ph": "melee / 30/120 ft"},
        {"key": "value", "label": "value (gp)"},
        {"key": "weight", "label": "weight (lb)"},
    ]},
    {"cat": "Armor", "fields": [
        {"key": "ac", "label": "AC", "ph": "16"},
        {"key": "armorType", "label": "type", "type": "select",
         "options": ["light", "medium", "heavy", "shield"]},
        {"key": "strReq", "label": "strength req", "ph": "13"},
        {"key": "dexCap", "label": "max dex bonus", "ph": "2"},
        {"key": "value", "label": "value (gp)"},
        {"key": "weight", "label": "weight (lb)"},
    ]},
    {"cat": "Potion", "fields": [
        {"key": "effect", "label": "effect", "type": "area", "ph": "heals 2d4+2 hp"},
        {"key": "duration", "label": "duration", "ph": "instant / 1 hour"},
        {"key": "rarity", "label": "rarity", "type": "select", "options": RARITY},
        {"key": "value", "label": "value (gp)"},
    ]},
    {"cat": "Scroll", "fields": [
        {"key": "spell", "label": "spell", "ph": "fireball"},
        {"key": "level", "label": "level", "ph": "3"},
        {"key": "dc", "label": "save DC", "ph": "15"},
        {"key": "value", "label": "value (gp)"},
    ]},
    {"cat": "Wand / Staff / Rod", "fields": [
        {"key": "charges", "label": "charges", "ph": "7"},
        {"key": "recharge", "label": "recharge", "ph": "1d6+1 at dawn"},
        {"key": "rarity", "label": "rarity", "type": "select", "options": RARITY},
        {"key": "attunement", "label": "attunement", "type": "select",
         "options": ["no", "yes", "by a spellcaster", "by a cleric or paladin"]},
        {"key": "effect", "label": "effect", "type": "area"},
        {"key": "value", "label": "value (gp)"},
    ]},
    {"cat": "Wondrous item", "fields": [
        {"key": "rarity", "label": "rarity", "type": "select", "options": RARITY},
        {"key": "attunement", "label": "attunement", "type": "select",
         "options": ["no", "yes", "by a spellcaster", "by a cleric or paladin"]},
        {"key": "effect", "label": "effect", "type": "area"},
        {"key": "value", "label": "value (gp)"},
    ]},
    {"cat": "Adventuring gear", "fields": [
        {"key": "use", "label": "use", "type": "area"},
        {"key": "value", "label": "value (gp)"},
        {"key": "weight", "label": "weight (lb)"},
    ]},
    {"cat": "Tool", "fields": [
        {"key": "use", "label": "use", "type": "area"},
        {"key": "value", "label": "value (gp)"},
        {"key": "weight", "label": "weight (lb)"},
    ]},
    {"cat": "Treasure", "fields": [
        {"key": "rarity", "label": "rarity", "type": "select", "options": RARITY},
        {"key": "value", "label": "value (gp)"},
        {"key": "note", "label": "note", "type": "area"},
    ]},
    {"cat": "Other", "fields": [
        {"key": "effect", "label": "effect", "type": "area"},
        {"key": "value", "label": "value (gp)"},
    ]},
]
ITEM_CATS = [s["cat"] for s in ITEM_SCHEMA]
ITEM_FIELDS = {s["cat"]: {f["key"]: f for f in s["fields"]} for s in ITEM_SCHEMA}


def _load_items():
    try:
        with open(ITEMS) as fh:
            d = json.load(fh)
        if isinstance(d, dict):
            d = d.get("items")
        if isinstance(d, list):
            return [i for i in d if isinstance(i, dict) and isinstance(i.get("id"), str)]
    except (OSError, ValueError):
        pass
    return []


def _save_items(items):
    tmp = ITEMS + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"items": items}, fh, indent=1)
    os.replace(tmp, ITEMS)


def _valid_item(d):
    """Clean one item record: name, category, description, favourite flag and
    the attributes that category actually has. Unknown keys are dropped."""
    if not isinstance(d, dict):
        return None
    name = d.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        return None
    cat = d.get("cat")
    if cat not in ITEM_CATS:
        return None
    desc = d.get("desc")
    if desc is not None and not isinstance(desc, str):
        return None
    allowed = ITEM_FIELDS[cat]
    attrs = {}
    raw = d.get("attrs")
    if isinstance(raw, dict):
        for k, v in raw.items():
            if k not in allowed or not isinstance(v, (str, int, float)):
                continue
            v = str(v).strip()[:500]
            if v:
                attrs[k] = v
    out = {"name": name.strip()[:120], "cat": cat,
           "desc": (desc or "").strip()[:4000], "fav": bool(d.get("fav")),
           "attrs": attrs}
    iid = d.get("id")
    if isinstance(iid, str) and ITEM_ID.match(iid):
        out["id"] = iid
    else:
        out["id"] = "it" + uuid.uuid4().hex[:10]
    return out


# ---------- player characters (the Characters tab) ----------------------
CHARS = os.path.join(HERE, "characters.json")
CHAR_ID = re.compile(r"^ch[a-z0-9]{1,30}$")
ABILITIES = ["str", "dex", "con", "int", "wis", "cha"]
SKILLS = {
    "acrobatics": "dex", "animal-handling": "wis", "arcana": "int", "athletics": "str",
    "deception": "cha", "history": "int", "insight": "wis", "intimidation": "cha",
    "investigation": "int", "medicine": "wis", "nature": "int", "perception": "wis",
    "performance": "cha", "persuasion": "cha", "religion": "int", "sleight-of-hand": "dex",
    "stealth": "dex", "survival": "wis",
}
ALIGNMENTS = ["lawful good", "neutral good", "chaotic good", "lawful neutral",
              "neutral", "chaotic neutral", "lawful evil", "neutral evil",
              "chaotic evil", ""]


def _load_chars():
    try:
        with open(CHARS) as fh:
            d = json.load(fh)
        if isinstance(d, dict):
            d = d.get("characters")
        if isinstance(d, list):
            return [c for c in d if isinstance(c, dict) and isinstance(c.get("id"), str)]
    except (OSError, ValueError):
        pass
    return []


def _save_chars(chars):
    tmp = CHARS + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"characters": chars}, fh, indent=1)
    os.replace(tmp, CHARS)


def _txt(v, n):
    return v.strip()[:n] if isinstance(v, str) and v.strip() else ""


def _num(v, lo, hi, default=0):
    try:
        n = int(v)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _inv_entries(inv):
    out = []
    if not isinstance(inv, list):
        return out
    for x in inv[:120]:
        if isinstance(x, str) and x.strip():
            out.append(x.strip()[:80])
        elif isinstance(x, dict):
            iid = x.get("id")
            if isinstance(iid, str) and ITEM_ID.match(iid):
                rec = {"id": iid}
                nm = x.get("n")
                if isinstance(nm, str) and nm.strip():
                    rec["n"] = nm.strip()[:120]
                out.append(rec)
    return out[:60]


def _rows(v, keys, limit=60):
    out = []
    if not isinstance(v, list):
        return out
    for r in v[:limit]:
        if not isinstance(r, dict):
            continue
        rec = {}
        for k, n in keys.items():
            val = _txt(r.get(k), n)
            if val:
                rec[k] = val
        if rec.get(next(iter(keys))):
            out.append(rec)
    return out


def _valid_char(d):
    """One 5.5e (2024) character sheet. Unknown/oversized values are dropped."""
    if not isinstance(d, dict):
        return None
    name = _txt(d.get("name"), 120)
    if not name:
        return None
    abil = {}
    raw = d.get("abilities") if isinstance(d.get("abilities"), dict) else {}
    for a in ABILITIES:
        abil[a] = _num(raw.get(a), 1, 40, 10)
    saves = [a for a in ABILITIES if isinstance(d.get("saves"), list) and a in d["saves"]]
    skills = {}
    raw = d.get("skills") if isinstance(d.get("skills"), dict) else {}
    for k, v in raw.items():
        if k in SKILLS:
            n = _num(v, 0, 2, 0)
            if n:
                skills[k] = n
    hp = d.get("hp") if isinstance(d.get("hp"), dict) else {}
    out = {
        "id": d["id"] if isinstance(d.get("id"), str) and CHAR_ID.match(d["id"]) else "ch" + uuid.uuid4().hex[:10],
        "name": name,
        "player": _txt(d.get("player"), 80),
        "species": _txt(d.get("species"), 60),
        "lineage": _txt(d.get("lineage"), 60),
        "background": _txt(d.get("background"), 60),
        "align": d.get("align") if d.get("align") in ALIGNMENTS else "",
        "klass": _txt(d.get("klass"), 60),
        "subclass": _txt(d.get("subclass"), 60),
        "level": _num(d.get("level"), 1, 20, 1),
        "abilities": abil,
        "saves": saves,
        "skills": skills,
        "hp": {"max": _num(hp.get("max"), 0, 9999, 0),
               "cur": _num(hp.get("cur"), -999, 9999, 0),
               "temp": _num(hp.get("temp"), 0, 9999, 0)},
        "ac": _num(d.get("ac"), 0, 99, 10),
        "speed": _num(d.get("speed"), 0, 999, 30),
        "init": _num(d.get("init"), -20, 20, 0),
        "hitDice": _txt(d.get("hitDice"), 20),
        "spellAbility": d.get("spellAbility") if d.get("spellAbility") in ABILITIES else "",
        "spellSlots": _txt(d.get("spellSlots"), 200),
        "features": _rows(d.get("features"), {"n": 80, "g": 60, "d": 2000}),
        "attacks": _rows(d.get("attacks"), {"n": 80, "b": 20, "d": 80}),
        "spells": _rows(d.get("spells"), {"n": 80, "lvl": 4, "time": 12, "comp": 12, "d": 240}),
        "inv": _inv_entries(d.get("inv")),
        "gold": _txt(d.get("gold"), 40),
        "notes": _txt(d.get("notes"), 6000),
        "mini": _txt(d.get("mini"), 600),
        "cl": d["cl"].lower() if isinstance(d.get("cl"), str) and COLOR_HEX.match(d["cl"]) else "",
    }
    return out


# --- DnD Beyond import: their character-service payload -> our sheet ------
DDB_HOSTS = ("character-service.dndbeyond.com", "www.dndbeyond.com", "dndbeyond.com")
DDB_ID = re.compile(r"/character/v5/character/(\d+)")
DDB_ALIGN = {1: "lawful good", 2: "neutral good", 3: "chaotic good", 4: "lawful neutral",
             5: "neutral", 6: "chaotic neutral", 7: "lawful evil", 8: "neutral evil",
             9: "chaotic evil"}


def _ddb_pick(d, *path, default=""):
    cur = d
    for key in path:
        if isinstance(cur, dict):
            cur = cur.get(key)
        elif isinstance(cur, list) and isinstance(key, int) and -len(cur) <= key < len(cur):
            cur = cur[key]
        else:
            return default
    return cur if cur is not None else default


def _ddb_import(payload):
    """Map a DnD Beyond character JSON onto our sheet. Everything is optional:
    a missing section just leaves that field blank instead of failing."""
    if not isinstance(payload, dict):
        return None
    if isinstance(payload.get("character"), dict):
        payload = payload["character"]
    stats = {}
    for row in _ddb_pick(payload, "stats", default=[]) or []:
        if isinstance(row, dict) and isinstance(row.get("id"), int):
            stats[row["id"]] = row.get("value")
    for row in _ddb_pick(payload, "bonusStats", default=[]) or []:
        if isinstance(row, dict) and isinstance(row.get("id"), int) and row.get("value"):
            stats[row["id"]] = (stats.get(row["id"]) or 10) + row["value"]
    for row in _ddb_pick(payload, "overrideStats", default=[]) or []:
        if isinstance(row, dict) and isinstance(row.get("id"), int) and row.get("value"):
            stats[row["id"]] = row["value"]
    abil = {a: _num(stats.get(i), 1, 40, 10) for i, a in enumerate(ABILITIES, start=1)}

    classes = _ddb_pick(payload, "classes", default=[]) or []
    klass = subclass = ""
    level = 0
    features, attacks = [], []
    for c in classes if isinstance(classes, list) else []:
        if not isinstance(c, dict):
            continue
        level += _num(c.get("level"), 0, 20, 0)
        klass = klass or _ddb_pick(c, "definition", "name")
        subclass = subclass or _ddb_pick(c, "subclassDefinition", "name")
        for cf in (c.get("classFeatures") or []):
            nm = _ddb_pick(cf, "definition", "name")
            ds = _ddb_pick(cf, "definition", "description")
            if nm:
                features.append({"n": nm, "d": str(ds)[:2000]})
    for f in (_ddb_pick(payload, "feats", default=[]) or []):
        nm = _ddb_pick(f, "definition", "name")
        if nm:
            features.append({"n": nm, "d": str(_ddb_pick(f, "definition", "description"))[:2000]})
    # actions: attacks carry to-hit and damage in their definition
    for act in (_ddb_pick(payload, "actions", default=[]) or []):
        nm = _ddb_pick(act, "name")
        if not nm:
            continue
        dmg = act.get("damage") if isinstance(act.get("damage"), dict) else {}
        dice = str(dmg.get("diceString") or "")
        bonus = act.get("toHitBonus")
        if dice or bonus is not None:
            attacks.append({"n": str(nm)[:80],
                            "b": ("%+d" % bonus) if isinstance(bonus, int) else "",
                            "d": dice[:80]})

    inv = []
    for it in (_ddb_pick(payload, "inventory", default=[]) or []):
        nm = _ddb_pick(it, "definition", "name")
        if nm:
            qty = _num(it.get("quantity"), 1, 999, 1)
            inv.append(("%s x%d" % (nm, qty)) if qty > 1 else str(nm))

    gp = _ddb_pick(payload, "currencies", "gp", default=0)
    pp = _ddb_pick(payload, "currencies", "pp", default=0)
    money = []
    if _num(pp, 0, 999999): money.append("%d pp" % _num(pp, 0, 999999))
    if _num(gp, 0, 999999): money.append("%d gp" % _num(gp, 0, 999999))

    hp_max = _num(payload.get("overrideHitPoints") or _ddb_pick(payload, "baseHitPoints"), 0, 9999,
                  _num(_ddb_pick(payload, "hitPointMaximum"), 0, 9999, 0))
    sheet = {
        "name": _txt(payload.get("name"), 120),
        "player": _txt(_ddb_pick(payload, "username"), 80),
        "species": _txt(_ddb_pick(payload, "race", "fullName")
                        or _ddb_pick(payload, "race", "baseRaceName"), 60),
        "background": _txt(_ddb_pick(payload, "background", "definition", "name"), 60),
        "align": DDB_ALIGN.get(payload.get("alignmentId"), ""),
        "klass": _txt(klass, 60),
        "subclass": _txt(subclass, 60),
        "level": level or 1,
        "abilities": abil,
        "saves": [],
        "skills": {},
        "hp": {"max": hp_max, "cur": _num(payload.get("currentHitPoints"), -999, 9999, hp_max), "temp": 0},
        "ac": _num(payload.get("armorClass"), 0, 99, 10),
        "speed": _num(_ddb_pick(payload, "race", "weightSpeeds", "normal", "walk"), 0, 999, 30),
        "init": _num(payload.get("initiative"), -20, 20, 0),
        "hitDice": "",
        "spellAbility": "",
        "spellSlots": "",
        "features": features[:60],
        "attacks": attacks[:40],
        "inv": inv,
        "gold": ", ".join(money),
        "notes": "",
        "mini": "",
        "cl": "",
    }
    return _valid_char(sheet)


def _load_scales():
    try:
        with open(SCALES) as fh:
            d = json.load(fh)
        if isinstance(d, dict):
            return {k: v for k, v in d.items()
                    if isinstance(k, str) and isinstance(v, (int, float)) and 0.05 <= v <= 8}
    except (OSError, ValueError):
        pass
    return {}


def _save_scales(sc):
    tmp = SCALES + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(sc, fh)
    os.replace(tmp, SCALES)
CELL = re.compile(r"^-?\d+,-?\d+$")
PID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def _open_cmd(path):
    """Command that opens `path` in a slicer; BAMBU_CMD wins ({file} placeholder)."""
    import shutil as _sh
    env = os.environ.get("BAMBU_CMD")
    if env:
        parts = env.split()
        if any("{file}" in x for x in parts):
            return [x.replace("{file}", path) for x in parts]
        return parts + [path]
    for name in ("bambu-studio", "BambuStudio", "bambu_studio"):
        exe = _sh.which(name)
        if exe:
            return [exe, path]
    flat = _sh.which("flatpak")
    if flat:
        return [flat, "run", "com.bambulab.BambuStudio", path]
    xdg = _sh.which("xdg-open")
    if xdg:
        return [xdg, path]
    return None


COLOR_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def _placement_meta(v):
    """Per-object annotations the editor keeps next to a piece: name, colour,
    carried inventory, DM notes. Everything is optional and sanitised."""
    out = {}
    nm = v.get("nm")
    if isinstance(nm, str) and nm.strip():
        out["nm"] = nm.strip()[:60]
    cl = v.get("cl")
    if isinstance(cl, str) and COLOR_HEX.match(cl):
        out["cl"] = cl.lower()
    iv = v.get("inv")
    if isinstance(iv, list):
        items = []
        for x in iv[:80]:
            if isinstance(x, str):
                if x.strip():
                    items.append(x.strip()[:80])
            elif isinstance(x, dict):
                # a reference to an item from the Items tab (id + name snapshot)
                iid = x.get("id")
                if isinstance(iid, str) and ITEM_ID.match(iid):
                    rec = {"id": iid}
                    nm = x.get("n")
                    if isinstance(nm, str) and nm.strip():
                        rec["n"] = nm.strip()[:120]
                    items.append(rec)
        if items:
            out["inv"] = items[:40]
    nt = v.get("nt")
    if isinstance(nt, str) and nt.strip():
        out["nt"] = nt[:4000]
    # a dungeon token placed from the Characters tab
    ch = v.get("ch")
    if isinstance(ch, str) and CHAR_ID.match(ch):
        out["ch"] = ch
    return out


def _valid_dungeon(d):
    if not isinstance(d, dict):
        return None
    name = d.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        return None
    cells = d.get("cells")
    if not isinstance(cells, dict) or len(cells) > 5000:
        return None
    clean = {}
    scale = 2 if d.get("v") == 1 else 1
    for k, v in cells.items():
        if not isinstance(k, str) or not CELL.match(k):
            return None
        x, z = (int(n) * scale for n in k.split(","))
        if abs(x) > 128 or abs(z) > 128:
            return None
        if not isinstance(v, dict) or not isinstance(v.get("k"), str):
            return None
        kk = v["k"]
        if not kk or len(kk) > 600 or ".." in kk.split("/"):
            return None
        r = v.get("r", 0)
        if r not in (0, 90, 180, 270):
            return None
        cell = {"k": kk, "r": r}
        cell.update(_placement_meta(v))
        pid = v.get("_id")
        if isinstance(pid, str) and PID.match(pid):
            cell["_id"] = pid
        clean["%d,%d" % (x, z)] = cell
    stds = d.get("standees", [])
    if not isinstance(stds, list) or len(stds) > 2000:
        return None
    clean_s = []
    for s in stds:
        if not isinstance(s, dict):
            return None
        kk, r, x, z = s.get("k"), s.get("r", 0), s.get("x"), s.get("z")
        if not isinstance(kk, str) or not kk or len(kk) > 600 or ".." in kk.split("/"):
            return None
        if r not in (0, 90, 180, 270):
            return None
        if not isinstance(x, int) or not isinstance(z, int):
            return None
        x, z = x * scale, z * scale
        if abs(x) > 128 or abs(z) > 128:
            return None
        sd = {"k": kk, "r": r, "x": x, "z": z}
        sd.update(_placement_meta(s))
        pid = s.get("_id")
        if isinstance(pid, str) and PID.match(pid):
            sd["_id"] = pid
        clean_s.append(sd)
    notes = d.get("notes")
    out = {"name": name.strip(), "cells": clean, "standees": clean_s, "v": 2}
    if isinstance(notes, str) and notes.strip():
        out["notes"] = notes[:20000]          # DM notes for the session
    return out


def _load_design(did):
    try:
        with open(os.path.join(DD, did, "design.json")) as fh:
            d = json.load(fh)
    except (OSError, ValueError):
        return None
    clean = _valid_dungeon(d)
    if clean is None:
        return None
    try:
        clean["updated"] = time.strftime("%Y-%m-%d", time.localtime(
            os.path.getmtime(os.path.join(DD, did, "design.json"))))
    except OSError:
        clean["updated"] = ""
    return clean

def _valid_custom(d):
    if not isinstance(d, dict):
        return None
    name = d.get("name")
    fp = d.get("fp")
    parts = d.get("parts")
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        return None
    if (not isinstance(fp, list) or len(fp) != 2 or
            not all(isinstance(v, (int, float)) for v in fp)):
        return None
    if not isinstance(parts, list) or not 1 <= len(parts) <= 50:
        return None
    clean = []
    for r in parts:
        if not isinstance(r, dict):
            return None
        p, role = r.get("p"), r.get("role")
        if not isinstance(p, str) or not p or len(p) > 500 or p.startswith("/") or ".." in p.split("/"):
            return None
        o = r.get("o", [0, 0, 0])
        ry = r.get("ry", 0)
        if (not isinstance(o, list) or len(o) != 3 or
                not all(isinstance(v, (int, float)) for v in o) or
                not isinstance(ry, (int, float))):
            return None
        clean.append({"p": p, "role": str(role)[:20] if isinstance(role, str) else "extra",
                      "o": [float(v) for v in o], "ry": float(ry)})
    return {"name": name.strip(), "fp": [float(v) for v in fp], "parts": clean}

MIME = {".html": "text/html", ".js": "text/javascript", ".json": "application/json",
        ".stl": "model/stl", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".md": "text/plain",
        ".yaml": "text/plain", ".mov": "video/quicktime", ".mjs": "text/javascript"}

# compressed copies of the big JSON files, keyed by (path, mtime, size)
_GZ = {}


def _etag(path):
    try:
        st = os.stat(path)
    except OSError:
        return None
    return '"%x-%x"' % (int(st.st_mtime_ns), st.st_size)


def _gz_bytes(path):
    """gzip the file once; returns (bytes, etag) or (None, None)."""
    et = _etag(path)
    if not et:
        return None, None
    hit = _GZ.get(path)
    if hit and hit[0] == et:
        return hit[1], et
    try:
        with open(path, "rb") as fh:
            body = gzip.compress(fh.read(), 6)
    except OSError:
        return None, None
    _GZ[path] = (et, body)
    if len(_GZ) > 8:
        _GZ.pop(next(iter(_GZ)))
    return body, et


class H(http.server.BaseHTTPRequestHandler):
    server_version = "dndedit/1"

    def _send(self, data, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _send_json_file(self, path):
        """Big generated JSON: revalidate with an ETag, gzip when accepted."""
        et = _etag(path)
        if not et:
            return self.send_error(404)
        if self.headers.get("If-None-Match") == et:
            self.send_response(304)
            self.send_header("ETag", et)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        body, _ = _gz_bytes(path)
        accepts = "gzip" in (self.headers.get("Accept-Encoding") or "")
        if body is None:
            return self._send_file(path)
        payload = body if accepts else None
        if payload is None:
            try:
                with open(path, "rb") as fh:
                    payload = fh.read()
            except OSError:
                return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(path)[1].lower(),
                                                  "application/json"))
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("ETag", et)
        self.send_header("Cache-Control", "no-cache")
        if accepts:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        self.wfile.write(payload)

    def _send_file(self, path):
        ext = os.path.splitext(path)[1].lower()
        try:
            fh = open(path, "rb")
        except OSError:
            self.send_error(404)
            return
        et = _etag(path)
        if et and self.headers.get("If-None-Match") == et:
            fh.close()
            self.send_response(304)
            self.send_header("ETag", et)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(os.path.getsize(path)))
        if et:
            self.send_header("ETag", et)
            self.send_header("Cache-Control", "no-cache")     # revalidate, don't refetch
        self.end_headers()
        shutil.copyfileobj(fh, self.wfile)
        fh.close()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = u.path
        if p in ("/", "/index.html"):
            return self._send_file(os.path.join(HERE, "index.html"))
        if p == "/app.js":
            return self._send_file(os.path.join(HERE, "app.js"))
        if p.startswith("/js/"):
            rel = urllib.parse.unquote(p[len("/js/"):])
            ap = os.path.realpath(os.path.join(HERE, "js", rel))
            if not ap.startswith(os.path.join(HERE, "js") + os.sep) or not os.path.isfile(ap):
                return self.send_error(404)
            return self._send_file(ap)
        if p == "/api/index":
            idx = os.path.join(HERE, "index.json")
            # rebuild only when the file is missing or explicitly asked for:
            # rescanning on every request (the old 2s mtime rule) blocked the
            # server and rewrote 3.5 MB for no reason
            refresh = "refresh=1" in (u.query or "")
            if not os.path.exists(idx) or refresh:
                try:
                    rebuild_index()
                except Exception:
                    pass
            if not os.path.exists(idx):
                hint = ("no model library at " + BASE_DIR +
                        " — point DND_BASE at it, or run: python3 scan.py") if not library_present() \
                       else "no index.json, run: python3 scan.py"
                msg = json.dumps({"error": hint}).encode()
                self.send_response(503)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(msg)))
                self.end_headers()
                return self.wfile.write(msg)
            return self._send_json_file(idx)
        if p == "/api/inventory":
            return self._send(json.dumps({"counts": _load_inv()}).encode(), "application/json")
        if p == "/api/settings":
            return self._send(json.dumps(_settings_public()).encode(), "application/json")
        if p == "/api/settings/models":
            try:
                models = _provider_models(_load_settings())
            except Exception as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json")
            return self._send(json.dumps({"models": models}).encode(), "application/json")
        if p == "/api/items":
            return self._send(json.dumps({"items": _load_items(), "schema": ITEM_SCHEMA}).encode(),
                              "application/json")
        if p == "/api/sample":
            global _sample_index
            if _sample_index is None:
                try:
                    _sample_index = scan.build(SAMPLE)
                except Exception as exc:
                    return self._send(json.dumps({"error": str(exc)}).encode(), "application/json")
            body = {k: v for k, v in _sample_index.items() if not k.startswith("_")}
            return self._send(json.dumps(body).encode(), "application/json")
        if p.startswith("/sample/"):
            rel = urllib.parse.unquote(p[len("/sample/"):])
            ap = os.path.realpath(os.path.join(SAMPLE, rel))
            if not ap.startswith(SAMPLE + os.sep) or not os.path.isfile(ap):
                return self.send_error(404)
            return self._send_file(ap)
        if p == "/api/spells":
            if not os.path.exists(SPELLS):
                return self._send(b'{"spells":[]}', "application/json")
            return self._send_json_file(SPELLS)
        if p == "/api/characters":
            return self._send(json.dumps({"characters": _load_chars()}).encode(), "application/json")
        if p == "/api/scales":
            return self._send(json.dumps({"scales": _load_scales()}).encode(), "application/json")
        if p == "/api/dungeons":
            out = []
            try:
                names = sorted(os.listdir(DD))
            except OSError:
                names = []
            for did in names:
                if not CID.match(did):
                    continue
                d = _load_design(did)
                if d is None:
                    continue
                out.append({"id": did, "name": d["name"], "updated": d.get("updated", ""),
                            "ncells": len(d["cells"])})
            return self._send(json.dumps({"dungeons": out}).encode(), "application/json")
        if p.startswith("/api/dungeons/"):
            did = urllib.parse.unquote(p[len("/api/dungeons/"):]).strip("/")
            if not CID.match(did):
                return self.send_error(400)
            d = _load_design(did)
            if d is None:
                return self.send_error(404)
            d["id"] = did
            return self._send(json.dumps(d).encode(), "application/json")
        if p == "/api/customs":
            out = []
            try:
                names = sorted(os.listdir(CUSTOM))
            except OSError:
                names = []
            for cid in names:
                if not CID.match(cid):
                    continue
                d = _load_custom(cid)
                if d is not None:
                    d["id"] = cid
                    d["hasStl"] = os.path.isfile(os.path.join(CUSTOM, cid, "tile.stl"))
                    out.append(d)
            return self._send(json.dumps({"customs": out}).encode(), "application/json")
        if p.startswith("/api/customs/") and p.endswith("/stl"):
            cid = urllib.parse.unquote(p[len("/api/customs/"):-len("/stl")].strip("/"))
            if not CID.match(cid):
                return self.send_error(400)
            f = os.path.realpath(os.path.join(CUSTOM, cid, "tile.stl"))
            if not f.startswith(CUSTOM + os.sep) or not os.path.isfile(f):
                return self.send_error(404)
            return self._send_file(f)
        if p == "/api/open":
            # hand a model file to the slicer (Bambu Studio by default)
            key = urllib.parse.unquote(urllib.parse.parse_qs(u.query).get("key", [""])[0])
            root, _, rel = key.partition("/")
            rdir = ROOTS.get(root) or (CUSTOM if root == "custom" else None)
            if rdir is None or not rel:
                return self.send_error(400)
            ap = os.path.realpath(os.path.join(rdir, rel))
            if not ap.startswith(rdir + os.sep) or not os.path.isfile(ap):
                return self.send_error(404)
            cmd = _open_cmd(ap)
            if not cmd:
                return self._send(json.dumps({"ok": False, "error": "no slicer found"}).encode(),
                                  "application/json")
            try:
                subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 start_new_session=True)
            except OSError as e:
                return self._send(json.dumps({"ok": False, "error": str(e)}).encode(),
                                  "application/json")
            return self._send(json.dumps({"ok": True, "cmd": cmd[0], "file": ap}).encode(),
                              "application/json")
        if p.startswith("/src/"):
            rest = urllib.parse.unquote(p[len("/src/"):])
            root, _, rel = rest.partition("/")
            rdir = ROOTS.get(root)
            if rdir is None or not rel:
                return self.send_error(404)
            ap = os.path.realpath(os.path.join(rdir, rel))
            if not ap.startswith(rdir + os.sep) or os.path.isdir(ap):
                return self.send_error(403)
            return self._send_file(ap)
        if p.startswith("/tiles/"):
            rel = urllib.parse.unquote(p[len("/tiles/"):])
            ap = os.path.realpath(os.path.join(TILES, rel))
            if not ap.startswith(TILES + os.sep):
                return self.send_error(403)
            if os.path.isdir(ap):
                return self.send_error(404)
            return self._send_file(ap)
        return self.send_error(404)

    def _read_json(self, limit=1 << 20):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if n <= 0 or n > limit:
            return None
        try:
            return json.loads(self.rfile.read(n))
        except (ValueError, OSError):
            return None

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/api/characters":
            clean = _valid_char(self._read_json(limit=4 << 20))
            if clean is None:
                return self.send_error(400)
            chars = _load_chars()
            for i, c in enumerate(chars):
                if c.get("id") == clean["id"]:
                    chars[i] = clean
                    break
            else:
                chars.append(clean)
            if len(chars) > 500:
                return self.send_error(400)
            try:
                _save_chars(chars)
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps({"ok": True, "character": clean}).encode(), "application/json")
        if u.path == "/api/characters/import":
            body = self._read_json(limit=8 << 20)
            if not isinstance(body, dict):
                return self.send_error(400)
            payload = body.get("json")
            if payload is None:
                url = body.get("url")
                if not isinstance(url, str) or len(url) > 500:
                    return self.send_error(400)
                # only ever fetch a DnD Beyond character: no arbitrary URLs
                part = urllib.parse.urlparse(url)
                if part.scheme != "https" or part.hostname not in DDB_HOSTS:
                    return self._send(json.dumps({"error": "only DnD Beyond URLs are supported"}).encode(),
                                      "application/json", status=400)
                # a sheet link (…/characters/12345) is HTML: ask the service for JSON
                m = re.search(r"/characters/(\d+)", part.path) or re.fullmatch(r"(\d+)", url.strip())
                if m:
                    url = "https://character-service.dndbeyond.com/character/v5/character/" + m.group(1)
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
                    with urllib.request.urlopen(req, timeout=15) as fh:
                        payload = json.loads(fh.read(4 << 20))
                except Exception as exc:
                    return self._send(json.dumps({"error": "fetch failed: %s" % exc}).encode(),
                                      "application/json", status=502)
            sheet = _ddb_import(payload)
            if sheet is None:
                return self._send(json.dumps({"error": "could not read that character"}).encode(),
                                  "application/json", status=400)
            sheet["id"] = "ch" + uuid.uuid4().hex[:10]
            return self._send(json.dumps({"ok": True, "character": sheet}).encode(), "application/json")
        if u.path == "/api/items":
            clean = _valid_item(self._read_json())
            if clean is None:
                return self.send_error(400)
            items = _load_items()
            for i, it in enumerate(items):
                if it.get("id") == clean["id"]:
                    items[i] = clean
                    break
            else:
                items.append(clean)
            if len(items) > 5000:
                return self.send_error(400)
            try:
                _save_items(items)
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps({"ok": True, "item": clean}).encode(), "application/json")
        if u.path == "/api/inventory":
            d = self._read_json()
            if not isinstance(d, dict) or not isinstance(d.get("key"), str):
                return self.send_error(400)
            key = d["key"]
            if not key or len(key) > 600 or ".." in key.split("/"):
                return self.send_error(400)
            inv = _load_inv()
            if "count" in d:
                try:
                    count = int(d["count"])
                except (TypeError, ValueError):
                    return self.send_error(400)
            elif "delta" in d:
                try:
                    count = inv.get(key, 0) + int(d["delta"])
                except (TypeError, ValueError):
                    return self.send_error(400)
            else:
                return self.send_error(400)
            count = max(0, min(9999, count))
            if count:
                inv[key] = count
            else:
                inv.pop(key, None)
            if len(inv) > 20000:
                return self.send_error(400)
            try:
                _save_inv(inv)
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps({"key": key, "count": count}).encode(),
                              "application/json")
        if u.path == "/api/ai/tile":
            d = self._read_json(limit=64 << 20)
            if not isinstance(d, dict) or not isinstance(d.get("prompt"), str) or not d["prompt"].strip():
                return self.send_error(400)
            try:
                out = ai.generate_tile(d["prompt"].strip(), _load_settings())
            except Exception as exc:
                out = {"error": "generation failed: %s" % exc}
            return self._send(json.dumps(out).encode(), "application/json")
        if u.path == "/api/ai/dungeon":
            d = self._read_json(limit=64 << 20)
            if not isinstance(d, dict) or not isinstance(d.get("prompt"), str) or not d["prompt"].strip():
                return self.send_error(400)
            cur = d.get("current")
            if not isinstance(cur, dict) or not isinstance(cur.get("cells"), dict):
                cur = None
            try:
                out = ai.generate_dungeon(d["prompt"].strip(), _load_settings(), current=cur)
            except Exception as exc:
                out = {"error": "generation failed: %s" % exc}
            return self._send(json.dumps(out).encode(), "application/json")
        if u.path == "/api/settings":
            d = self._read_json()
            if not isinstance(d, dict):
                return self.send_error(400)
            base = d.get("baseUrl")
            if base is not None and (not isinstance(base, str) or not base.startswith("http")):
                return self.send_error(400)
            cur = _load_settings()
            merged = {
                "baseUrl": base if base is not None else cur["baseUrl"],
                # an empty apiKey means "keep the saved one"
                "apiKey": d["apiKey"] if isinstance(d.get("apiKey"), str) and d["apiKey"] else cur["apiKey"],
                "modelTile": d.get("modelTile") if isinstance(d.get("modelTile"), str) else cur["modelTile"],
                "modelDungeon": d.get("modelDungeon") if isinstance(d.get("modelDungeon"), str) else cur["modelDungeon"],
            }
            try:
                _save_settings(merged)
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps(_settings_public()).encode(), "application/json")
        if u.path == "/api/scales":
            d = self._read_json()
            if not isinstance(d, dict) or not isinstance(d.get("key"), str):
                return self.send_error(400)
            key = d["key"]
            if not key or len(key) > 600 or ".." in key.split("/"):
                return self.send_error(400)
            try:
                scale = round(float(d.get("scale", 0)), 3)
            except (TypeError, ValueError):
                return self.send_error(400)
            sc = _load_scales()
            if scale and abs(scale - 1) > 1e-9:
                if not 0.05 <= scale <= 8:
                    return self.send_error(400)
                sc[key] = scale
            else:
                sc.pop(key, None)
                scale = 0
            if len(sc) > 20000:
                return self.send_error(400)
            try:
                _save_scales(sc)
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps({"key": key, "scale": scale}).encode(),
                              "application/json")
        if u.path == "/api/dungeons":
            d = self._read_json()
            if not isinstance(d, dict):
                return self.send_error(400)
            did = d.get("id") or ""
            if did and (not isinstance(did, str) or not CID.match(did)):
                return self.send_error(400)
            if not did:
                did = "d%x" % int(time.time() * 1000)
            clean = _valid_dungeon(d)
            if clean is None:
                return self.send_error(400)
            try:
                os.makedirs(os.path.join(DD, did), exist_ok=True)
                tmp = os.path.join(DD, did, "design.json.tmp")
                with open(tmp, "w") as fh:
                    json.dump(clean, fh)
                os.replace(tmp, os.path.join(DD, did, "design.json"))
            except OSError:
                return self.send_error(500)
            return self._send(json.dumps({"ok": True, "id": did}).encode(),
                              "application/json")
        if u.path != "/api/customs":
            return self.send_error(404)
        d = self._read_json()
        if d is None:
            return self.send_error(400)
        cid = d.get("id") or ""
        if not isinstance(cid, str) or not CID.match(cid):
            import time as _t
            cid = "c%x" % int(_t.time() * 1000)
        clean = _valid_custom(d)
        if clean is None:
            return self.send_error(400)
        clean["id"] = cid
        dest = os.path.join(CUSTOM, cid)
        try:
            os.makedirs(dest, exist_ok=True)
            tmp = os.path.join(dest, "tile.json.tmp")
            with open(tmp, "w") as fh:
                json.dump(clean, fh)
            os.replace(tmp, os.path.join(dest, "tile.json"))
        except OSError:
            return self.send_error(500)
        return self._send(json.dumps({"ok": True, "id": cid}).encode(), "application/json")

    def do_DELETE(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.startswith("/api/dungeons/"):
            did = urllib.parse.unquote(u.path[len("/api/dungeons/"):]).split("/")[0]
            if not CID.match(did):
                return self.send_error(400)
            target = os.path.join(DD, did)
            # keep a copy of design.json before the folder goes away
            try:
                os.makedirs(os.path.join(DD, ".backups"), exist_ok=True)
                src = os.path.join(target, "design.json")
                if os.path.isfile(src):
                    shutil.copy2(src, os.path.join(
                        DD, ".backups", "%s-%d.json" % (did, int(time.time()))))
            except OSError:
                pass
            try:
                # never destroy a layout outright: move it to .trash like the MCP does
                trash = os.path.join(DD, ".trash")
                os.makedirs(trash, exist_ok=True)
                dest = os.path.join(trash, "%s-%d" % (did, int(time.time())))
                if os.path.isdir(target):
                    shutil.move(target, dest)
            except FileNotFoundError:
                pass
            except OSError:
                return self.send_error(500)
            return self._send(b'{"ok": true}', "application/json")
        if u.path.startswith("/api/characters/"):
            cid = urllib.parse.unquote(u.path[len("/api/characters/"):]).split("/")[0]
            if not CHAR_ID.match(cid):
                return self.send_error(400)
            chars = _load_chars()
            left = [c for c in chars if c.get("id") != cid]
            if len(left) != len(chars):
                try:
                    _save_chars(left)
                except OSError:
                    return self.send_error(500)
            return self._send(b'{"ok": true}', "application/json")
        if u.path.startswith("/api/items/"):
            iid = urllib.parse.unquote(u.path[len("/api/items/"):]).split("/")[0]
            if not ITEM_ID.match(iid):
                return self.send_error(400)
            items = _load_items()
            left = [i for i in items if i.get("id") != iid]
            if len(left) != len(items):
                try:
                    _save_items(left)
                except OSError:
                    return self.send_error(500)
            return self._send(b'{"ok": true}', "application/json")
        if not u.path.startswith("/api/customs/"):
            return self.send_error(404)
        cid = urllib.parse.unquote(u.path[len("/api/customs/"):]).split("/")[0]
        if not CID.match(cid):
            return self.send_error(400)
        target = os.path.realpath(os.path.join(CUSTOM, cid))
        if not target.startswith(CUSTOM + os.sep) or target == CUSTOM:
            return self.send_error(403)
        try:
            shutil.rmtree(target)
        except FileNotFoundError:
            pass
        except OSError:
            return self.send_error(500)
        return self._send(b'{"ok": true}', "application/json")

    def _read_bytes(self, limit=500 << 20):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if n <= 0 or n > limit:
            return None
        try:
            data = self.rfile.read(n)
        except OSError:
            return None
        return data if len(data) == n else None

    @staticmethod
    def _looks_like_stl(data):
        # binary STL: 80-byte header, uint32 triangle count, 50 bytes/triangle
        import struct as _s
        if len(data) < 84:
            return False
        try:
            (count,) = _s.unpack_from("<I", data, 80)
        except _s.error:
            return False
        return len(data) == 84 + count * 50

    def do_PUT(self):
        u = urllib.parse.urlparse(self.path)
        if not (u.path.startswith("/api/customs/") and u.path.endswith("/stl")):
            return self.send_error(404)
        cid = urllib.parse.unquote(u.path[len("/api/customs/"):-len("/stl")].strip("/"))
        if not CID.match(cid):
            return self.send_error(400)
        facedir = os.path.realpath(os.path.join(CUSTOM, cid))
        if (not facedir.startswith(CUSTOM + os.sep) or facedir == CUSTOM
                or not os.path.isfile(os.path.join(facedir, "tile.json"))):
            return self.send_error(404)
        data = self._read_bytes()
        if data is None or not self._looks_like_stl(data):
            return self.send_error(400)
        try:
            tmp = os.path.join(facedir, "tile.stl.tmp")
            with open(tmp, "wb") as fh:
                fh.write(data)
            os.replace(tmp, os.path.join(facedir, "tile.stl"))
        except OSError:
            return self.send_error(500)
        return self._send(b'{"ok": true}', "application/json")

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer((HOST, PORT), H)
    print(f"dnd-editor on http://{HOST}:{PORT}  tiles={TILES}", flush=True)
    srv.serve_forever()
