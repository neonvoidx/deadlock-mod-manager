import { expect, it } from "bun:test";
import type { CompLockItem } from "@/types/generated/CompLockItem";
import type { CompLockData } from "@/types/generated/CompLockData";
import {
  component,
  defaults,
  engine,
  estimate,
  installed,
  planChanges,
  sourceFor,
  toggle,
} from "./selection";

const item = (id: string): CompLockItem => ({
  id,
  title: id,
  text: "",
  group: null,
  warn: null,
  on: false,
  avg: "+10%",
  low: null,
  est_avg: null,
  est_low: null,
  before: null,
  after: null,
  fov: null,
  choice: [],
  gameinfo: {},
  pak: null,
  variants: {},
});
const hud: CompLockItem = {
  ...item("hud"),
  pak: "hud.vpk",
  choice: [
    {
      id: "vanilla",
      title: "Vanilla",
      avg: null,
      low: null,
      default: false,
      flag: "vanilla",
      pak: "vanilla.vpk",
      gameinfo: {},
      gameinfo_off: {},
      clip: null,
    },
    {
      id: "cumulative",
      title: "Cumulative",
      avg: "+2%",
      low: null,
      default: true,
      flag: null,
      pak: null,
      gameinfo: {},
      gameinfo_off: {},
      clip: null,
    },
  ],
};
const data: CompLockData = {
  catalog: {
    game: "1",
    revision: 10,
    base: [hud, item("gameinfo")],
    option: [
      {
        ...item("cloth"),
        pak: "cloth.vpk",
        gameinfo: { cloth_update: "false" },
      },
    ],
    est_scale: { avg: 1, low: 1, n: 2 },
    cached: false,
  },
  sizes: {},
  hashes: { "hud.vpk": "a", "vanilla.vpk": "b" },
};

it("keeps HUD-only installs independent and resolves the selected variant", () => {
  const s = toggle(data, defaults(data), "gameinfo", false);
  expect(engine(data, s)).toBeNull();
  expect(sourceFor(hud, s, data)).toBe("complock/hud/cumulative/a");
  expect(sourceFor(hud, { ...s, choices: { hud: "vanilla" } }, data)).toBe(
    "complock/hud/vanilla/b",
  );
  expect(estimate(data, defaults(data)).avg).toBe("21.0");
});

it("includes engine settings when installing cloth and clears dependent options on removal", () => {
  const s = toggle(data, installed(data, []), "cloth", true);
  expect(engine(data, s)?.options).toEqual(["cloth"]);
  expect(toggle(data, s, "gameinfo", false).enabled).toEqual([]);
});

it("recovers the global FOV without treating another profile's VPKs as installed", () => {
  const s = installed(data, [], "complock:9:2.25:cumulative:cloth");
  expect(s.ratio).toBe("2.25");
  expect(s.enabled).toEqual(["gameinfo"]);
});

it("does not apply the rest of the default pack when installing HUD individually", () => {
  const plan = planChanges(data, defaults(data), [], undefined, "hud");
  expect(plan.writeEngine).toBe(false);
  expect(plan.wanted.map((item) => item.id)).toEqual(["hud"]);
});

it("previews both the mod and global settings for a cloth-only install", () => {
  const s = toggle(data, installed(data, []), "cloth", true);
  const plan = planChanges(data, s, [], undefined, "cloth");
  expect(plan.writeEngine).toBe(true);
  expect(plan.wanted.map((item) => item.id)).toEqual(["cloth"]);
  expect(plan.next?.options).toEqual(["cloth"]);
});

it("preserves global HUD and cloth settings when adjusting FOV in a different profile", () => {
  const config = "complock:9:2.25:cumulative:cloth";
  const selection = { ...installed(data, [], config), ratio: "2.15" };
  const plan = planChanges(data, selection, [], config, "gameinfo");
  expect(plan.wanted).toEqual([]);
  expect(plan.next).toEqual({
    revision: 10,
    ratio: "2.15",
    hud: "cumulative",
    options: ["cloth"],
  });
  expect(planChanges(data, selection, [], config, "hud").next?.hud).toBe(
    "none",
  );
});

it("only manages local mods with a complete CompLock source", () => {
  const installSource = `complock/cloth//${"a".repeat(64)}`;
  expect(component({ remoteId: "local-1", installSource })).toBe("cloth");
  expect(component({ remoteId: "123", installSource })).toBeUndefined();
  expect(
    component({ remoteId: "local-1", installSource: "complock/cloth" }),
  ).toBeUndefined();
});
