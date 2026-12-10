// Official 5.5e (2024 PHB) enumerations used by the character sheet, so fields
// that name official things are pickers instead of free text.
//
// Everything is plain data + tiny lookups, so adding a subclass or a weapon is
// one line here and nothing else changes. Options lists always keep whatever
// the sheet already holds even when it is not in the official list (imports,
// homebrew), so nothing gets silently dropped.

export const ALIGNMENTS = ["", "lawful good", "neutral good", "chaotic good",
  "lawful neutral", "neutral", "chaotic neutral", "lawful evil", "neutral evil",
  "chaotic evil"];

// 2024 species, with the lineages each one actually offers.
export const SPECIES = [
  {name: "Aasimar", lineages: []},
  {name: "Dragonborn", lineages: ["Black Dragon", "Blue Dragon", "Brass Dragon",
    "Bronze Dragon", "Copper Dragon", "Gold Dragon", "Green Dragon", "Red Dragon",
    "Silver Dragon", "White Dragon"]},
  {name: "Dwarf", lineages: []},
  {name: "Elf", lineages: ["Drow", "High Elf", "Wood Elf"]},
  {name: "Gnome", lineages: ["Forest Gnome", "Rock Gnome"]},
  {name: "Goliath", lineages: ["Cloud Giant Ancestry", "Fire Giant Ancestry",
    "Frost Giant Ancestry", "Hill Giant Ancestry", "Stone Giant Ancestry",
    "Storm Giant Ancestry"]},
  {name: "Halfling", lineages: []},
  {name: "Human", lineages: []},
  {name: "Orc", lineages: []},
  {name: "Tiefling", lineages: ["Abyssal Legacy", "Chthonic Legacy", "Infernal Legacy"]},
];

export const BACKGROUNDS = ["Acolyte", "Artisan", "Charlatan", "Criminal", "Entertainer",
  "Farmer", "Guard", "Guide", "Hermit", "Merchant", "Noble", "Sage", "Sailor", "Scribe",
  "Soldier", "Wayfarer"];

// Legacy (2014) backgrounds and species still seen on older sheets.
export const LEGACY_BACKGROUNDS = ["City Watch", "Clan Crafter", "Courtier",
  "Faction Agent", "Folk Hero", "Guild Artisan", "Haunted One", "Inheritor", "Knight",
  "Mercenary Veteran", "Outlander", "Pirate", "Spy", "Urban Bounty Hunter", "Urchin"];
export const LEGACY_SPECIES = ["Half-Elf", "Half-Orc"];

export const CLASSES = [
  {name: "Artificer", die: "d8", ability: "int", caster: "half",
    subclasses: ["Alchemist", "Armorer", "Artillerist", "Battle Smith"]},
  {name: "Barbarian", die: "d12", ability: "", caster: "none",
    subclasses: ["Path of the Berserker", "Path of the Wild Heart",
      "Path of the World Tree", "Path of the Zealot"]},
  {name: "Bard", die: "d8", ability: "cha", caster: "full",
    subclasses: ["College of Dance", "College of Glamour", "College of Lore",
      "College of Valor"]},
  {name: "Cleric", die: "d8", ability: "wis", caster: "full",
    subclasses: ["Life Domain", "Light Domain", "Trickery Domain", "War Domain"]},
  {name: "Druid", die: "d8", ability: "wis", caster: "full",
    subclasses: ["Circle of the Land", "Circle of the Moon", "Circle of the Sea",
      "Circle of the Stars"]},
  {name: "Fighter", die: "d10", ability: "", caster: "none",
    subclasses: ["Battle Master", "Champion", "Eldritch Knight", "Psi Warrior"]},
  {name: "Monk", die: "d8", ability: "wis", caster: "none",
    subclasses: ["Warrior of Mercy", "Warrior of Shadow", "Warrior of the Elements",
      "Warrior of the Open Hand"]},
  {name: "Paladin", die: "d10", ability: "cha", caster: "half",
    subclasses: ["Oath of Devotion", "Oath of Glory", "Oath of the Ancients",
      "Oath of Vengeance"]},
  {name: "Ranger", die: "d10", ability: "wis", caster: "half",
    subclasses: ["Beast Master", "Fey Wanderer", "Gloom Stalker", "Hunter"]},
  {name: "Rogue", die: "d8", ability: "", caster: "none",
    subclasses: ["Arcane Trickster", "Assassin", "Soulknife", "Thief"]},
  {name: "Sorcerer", die: "d6", ability: "cha", caster: "full",
    subclasses: ["Aberrant Sorcery", "Clockwork Sorcery", "Draconic Sorcery",
      "Wild Magic Sorcery"]},
  {name: "Warlock", die: "d8", ability: "cha", caster: "pact",
    subclasses: ["Archfey Patron", "Celestial Patron", "Fiend Patron",
      "Great Old One Patron"]},
  {name: "Wizard", die: "d6", ability: "int", caster: "full",
    subclasses: ["Abjurer", "Diviner", "Evoker", "Illusionist"]},
];

// Legacy subclass names, grouped by the class they belong to.
export const LEGACY_SUBCLASSES = {
  Barbarian: ["Path of the Ancestral Guardian", "Path of the Storm Herald",
    "Path of the Totem Warrior"],
  Bard: ["College of Eloquence", "College of Swords", "College of Whispers"],
  Cleric: ["Arcana Domain", "Death Domain", "Forge Domain", "Grave Domain",
    "Knowledge Domain", "Nature Domain", "Order Domain", "Peace Domain", "Tempest Domain"],
  Druid: ["Circle of Dreams", "Circle of Spores", "Circle of Wildfire"],
  Fighter: ["Arcane Archer", "Cavalier", "Samurai"],
  Monk: ["Way of the Astral Self", "Way of the Drunken Master", "Way of the Four Elements",
    "Way of the Kensei", "Way of the Long Death", "Way of the Open Hand",
    "Way of the Sun Soul"],
  Paladin: ["Oath of Conquest", "Oath of the Crown", "Oath of Redemption",
    "Oath of the Watchers"],
  Ranger: ["Drakewarden", "Horizon Walker", "Monster Slayer", "Swarmkeeper"],
  Rogue: ["Inquisitive", "Mastermind", "Phantom", "Scout", "Swashbuckler"],
  Sorcerer: ["Divine Soul", "Shadow Magic", "Storm Sorcery"],
  Warlock: ["Fathomless Patron", "Genie Patron", "Hexblade Patron", "Undead Patron",
    "Undying Patron"],
  Wizard: ["Bladesinging", "Chronurgy Magic", "Graviturgy Magic", "Necromancer",
    "Order of Scribes", "Transmuter", "War Magic"],
};

export const HIT_DICE = ["d6", "d8", "d10", "d12"];
export const SPELL_LEVELS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
export const CASTING_TIMES = ["1A", "1BA", "1R", "1 min", "10 min", "1 hr", "8 hr", "12 hr",
  "24 hr", "Special"];
export const COMPONENTS = ["V", "S", "M", "V,S", "V,M", "S,M", "V,S,M"];

// Weapons: name, damage, damage type. Selecting one fills the attack row.
export const WEAPONS = [
  ["Unarmed Strike", "1+STR", "Bludgeoning"],
  ["Club", "1d4", "Bludgeoning"], ["Dagger", "1d4", "Piercing"],
  ["Greatclub", "1d8", "Bludgeoning"], ["Handaxe", "1d6", "Slashing"],
  ["Javelin", "1d6", "Piercing"], ["Light Hammer", "1d4", "Bludgeoning"],
  ["Mace", "1d6", "Bludgeoning"], ["Quarterstaff", "1d6", "Bludgeoning"],
  ["Sickle", "1d4", "Slashing"], ["Spear", "1d6", "Piercing"],
  ["Dart", "1d4", "Piercing"], ["Light Crossbow", "1d8", "Piercing"],
  ["Shortbow", "1d6", "Piercing"], ["Sling", "1d4", "Bludgeoning"],
  ["Battleaxe", "1d8", "Slashing"], ["Flail", "1d8", "Bludgeoning"],
  ["Glaive", "1d10", "Slashing"], ["Greataxe", "1d12", "Slashing"],
  ["Greatsword", "2d6", "Slashing"], ["Halberd", "1d10", "Slashing"],
  ["Lance", "1d10", "Piercing"], ["Longsword", "1d8", "Slashing"],
  ["Maul", "2d6", "Bludgeoning"], ["Morningstar", "1d8", "Piercing"],
  ["Pike", "1d10", "Piercing"], ["Rapier", "1d8", "Piercing"],
  ["Scimitar", "1d6", "Slashing"], ["Shortsword", "1d6", "Piercing"],
  ["Trident", "1d8", "Piercing"], ["War Pick", "1d8", "Piercing"],
  ["Warhammer", "1d8", "Bludgeoning"], ["Whip", "1d4", "Slashing"],
  ["Blowgun", "1", "Piercing"], ["Hand Crossbow", "1d6", "Piercing"],
  ["Heavy Crossbow", "1d10", "Piercing"], ["Longbow", "1d8", "Piercing"],
  ["Net", "0", "—"],
].map(([name, dmg, type]) => ({name, dmg, type}));

// ---------- lookups used by the sheet -----------------------------------

export function speciesNames(){ return SPECIES.map(s => s.name); }

export function lineagesOf(species){
  const s = SPECIES.find(x => x.name.toLowerCase() === String(species || "").toLowerCase());
  return s ? s.lineages : [];
}

export function classInfo(name){
  return CLASSES.find(c => c.name.toLowerCase() === String(name || "").toLowerCase()) || null;
}

export function subclassesOf(klass){
  const c = classInfo(klass);
  const official = c ? c.subclasses : [];
  const legacy = Object.entries(LEGACY_SUBCLASSES)
    .find(([k]) => c && k.toLowerCase() === c.name.toLowerCase());
  const extra = legacy ? legacy[1] : [];
  // no class picked -> offer everything rather than an empty list
  if (!c){
    return [...new Set([...official, ...Object.values(LEGACY_SUBCLASSES).flat()])].sort();
  }
  return [...official, ...extra];
}

export function hitDieOf(klass){
  const c = classInfo(klass);
  return c ? c.die : "";
}

export function spellAbilityOf(klass){
  const c = classInfo(klass);
  return c ? c.ability : "";
}

// "1+STR" style damage is resolved against the character's scores.
export function resolveDamage(text, abilities){
  const str = Math.floor((((abilities && abilities.str) | 0 ? abilities.str : 10) - 10) / 2);
  return String(text || "")
    .replace(/\b1\s*\+\s*STR\b/gi, String(1 + str))
    .replace(/\bSTR\s*mod\b/gi, (str >= 0 ? "+" : "") + str);
}

export function weaponInfo(name){
  return WEAPONS.find(w => w.name.toLowerCase() === String(name || "").toLowerCase()) || null;
}

// Highest spell level a class can cast at that character level (2024 tables).
const FULL = [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9, 9];
const HALF = [0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5];
// Pact Magic caps at 5th level spells regardless of level beyond 9
const PACT = [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5];

export function maxSpellLevel(klass, level){
  const c = classInfo(klass);
  const lv = Math.max(1, Math.min(20, +level || 1));
  if (!c || c.caster === "none") return 0;
  const table = c.caster === "full" ? FULL : c.caster === "pact" ? PACT : HALF;
  return table[lv];
}

export function isCaster(klass){
  const c = classInfo(klass);
  return !!c && c.caster !== "none";
}

// Dropdown options for a value that may not be official (imported homebrew).
export function withValue(list, value){
  const out = [...list];
  const v = String(value || "").trim();
  if (v && !out.some(x => x.toLowerCase() === v.toLowerCase())) out.unshift(v);
  return out;
}

// Self-check for the tables above: run with
//   node -e "import('./js/dnddata.js').then(m => console.log(m.selfTestData()))"
export function selfTestData(){
  const fails = [];
  const check = (label, cond) => { if (!cond) fails.push(label); };

  check("13 classes", CLASSES.length === 13);
  check("unique class names", new Set(CLASSES.map(c => c.name)).size === CLASSES.length);
  check("every class has subclasses", CLASSES.every(c => c.subclasses.length >= 4));
  check("every die is official", CLASSES.every(c => HIT_DICE.includes(c.die)));
  check("casters have an ability",
    CLASSES.every(c => c.caster === "none" || ["str", "dex", "con", "int", "wis", "cha"].includes(c.ability)));
  check("10 species", SPECIES.length === 10);
  check("16 backgrounds", BACKGROUNDS.length === 16);
  check("legacy subclasses only for real classes",
    Object.keys(LEGACY_SUBCLASSES).every(k => CLASSES.some(c => c.name === k)));
  check("weapon damage looks like dice or a formula",
    WEAPONS.every(w => /^(\d+(d\d+)?|1\+STR)$/.test(w.dmg)));
  check("unarmed strike is 1 + STR", weaponInfo("Unarmed Strike").dmg === "1+STR");
  check("resolveDamage substitutes STR",
    resolveDamage(weaponInfo("Unarmed Strike").dmg + " Bludgeoning", {str: 16}) === "4 Bludgeoning"
    && resolveDamage(weaponInfo("Unarmed Strike").dmg + " Bludgeoning", {str: 8}) === "0 Bludgeoning");
  check("weapon names unique", new Set(WEAPONS.map(w => w.name)).size === WEAPONS.length);
  check("lineage filtered by species", lineagesOf("Elf").includes("Drow") && lineagesOf("Human").length === 0);
  check("subclass filtered by class",
    subclassesOf("Wizard").includes("Evoker") && !subclassesOf("Wizard").includes("Champion"));
  check("legacy subclass reachable", subclassesOf("Wizard").includes("Necromancer"));
  check("unknown class offers everything", subclassesOf("").length > 20);
  check("hit die by class", hitDieOf("Barbarian") === "d12" && hitDieOf("Wizard") === "d6");
  check("spell ability by class", spellAbilityOf("Cleric") === "wis");
  check("caster flags", isCaster("Wizard") && !isCaster("Fighter"));
  check("full caster progression", maxSpellLevel("Wizard", 1) === 1 && maxSpellLevel("Wizard", 5) === 3
    && maxSpellLevel("Wizard", 20) === 9);
  check("half caster progression", maxSpellLevel("Paladin", 1) === 1 && maxSpellLevel("Paladin", 5) === 2
    && maxSpellLevel("Paladin", 20) === 5);
  check("pact magic progression", maxSpellLevel("Warlock", 1) === 1 && maxSpellLevel("Warlock", 11) === 5);
  check("non-caster has no spell levels", maxSpellLevel("Fighter", 20) === 0);
  check("weapon lookup", weaponInfo("longsword") && weaponInfo("longsword").dmg === "1d8");
  check("non-weapon lookup is empty", weaponInfo("Laser Rifle") === null);
  check("withValue keeps homebrew", withValue(["A", "B"], "Z").includes("Z"));
  check("withValue ignores empties", withValue(["A"], "  ").length === 1);

  if (fails.length) console.error("[dnddata] failures:", fails);
  return {ok: fails.length === 0, checks: 28, failures: fails};
}
