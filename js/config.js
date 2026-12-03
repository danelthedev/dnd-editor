// Shared constants: grid units, labels, connector systems. No imports.

export const COL_LABEL = {all: "All", tiles: "Tiles", miniatures: "Minis", scatter: "Scatter",
  buildings: "Buildings", boats: "Boats", landscapes: "Landscapes",
  dungeonsticks: "Dungeon sticks", places_of_power: "Places of power",
  magnetic_wall_hangings: "Wall hangings", tools: "Tools", custom: "Custom"};

export const CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex"];

export const CONN_NAMES = {openlock: "OpenLock", openforge: "OpenForge", dragonlock: "DragonLock", dragonbite: "DragonBite", magnetic: "Magnetic", infinitylock: "InfinityLock", plain: "Plain", flex: "Flex"};

export const DU = 25.4, DGRID = 64, HU = DU / 2, HGRID = DGRID * 2;   // build area 64x64 inches

export const LOCK_TAGS = ["openlock", "dragonlock", "dragonbite", "infinitylock", "magnetic"];

export const TILEISH = ["tile", "floor", "wall", "door", "base"];

export const PILL_CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex", "unsupported", "topless", "filament", "snap"];

export const STOPWORDS = new Set([...PILL_CONN, "side", "low"]);
