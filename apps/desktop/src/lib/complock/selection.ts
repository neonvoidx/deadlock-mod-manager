import type { CompLockData } from "@/types/generated/CompLockData";
import type { CompLockItem } from "@/types/generated/CompLockItem";
import type { CompLockEngine } from "@/types/generated/CompLockEngine";
import { ModStatus, type LocalMod } from "@/types/mods";
import type { Selection } from "./types";

export function defaults({ catalog }: CompLockData): Selection {
  const items = [...catalog.base, ...catalog.option];
  return {
    enabled: [...catalog.base, ...catalog.option.filter((o) => o.on)].map(
      (o) => o.id,
    ),
    choices: Object.fromEntries(
      items.map((o) => [o.id, o.choice.find((c) => c.default)?.id ?? ""]),
    ),
    ratio: catalog.base.find((o) => o.fov)?.fov?.default ?? "0",
  };
}

export function packageFor(item: CompLockItem, s: Selection) {
  return item.choice.find((c) => c.id === s.choices[item.id])?.pak ?? item.pak;
}

export function sourceFor(
  item: CompLockItem,
  s: Selection,
  data: CompLockData,
) {
  const pak = packageFor(item, s);
  return pak
    ? `complock/${item.id}/${s.choices[item.id] ?? ""}/${data.hashes[pak]}`
    : null;
}

export function component(mod: Pick<LocalMod, "remoteId" | "installSource">) {
  if (!mod.remoteId.startsWith("local-") || !mod.installSource) return;
  return /^complock\/([\w-]+)\/[\w-]*\/[a-f0-9]{64}$/.exec(
    mod.installSource,
  )?.[1];
}

export function installed(
  data: CompLockData,
  mods: LocalMod[],
  configId?: string,
): Selection {
  const result = defaults(data);
  const enabled = new Set<string>();
  if (configId?.startsWith("complock:")) {
    const [, , ratio, , options] = configId.split(":");
    result.ratio = ratio ?? result.ratio;
    enabled.add("gameinfo");
    for (const id of options?.split(".") ?? []) {
      const option = data.catalog.option.find((item) => item.id === id);
      if (option && !option.pak) enabled.add(id);
    }
  }
  for (const mod of mods) {
    const id = component(mod);
    if (!id || mod.status !== ModStatus.Installed) continue;
    enabled.add(id);
    result.choices[id] = mod.installSource?.split("/")[2] ?? "";
  }
  return { ...result, enabled: [...enabled] };
}

export function engine(
  data: CompLockData,
  s: Selection,
): CompLockEngine | null {
  if (!s.enabled.includes("gameinfo")) return null;
  return {
    revision: data.catalog.revision,
    ratio: s.ratio,
    hud: s.enabled.includes("hud") ? (s.choices.hud ?? "none") : "none",
    options: data.catalog.option
      .filter(
        (o) => s.enabled.includes(o.id) && Object.keys(o.gameinfo).length > 0,
      )
      .map((o) => o.id),
  };
}

export function toggle(
  data: CompLockData,
  s: Selection,
  id: string,
  on: boolean,
) {
  const enabled = new Set(s.enabled);
  if (on) {
    enabled.add(id);
    if (
      data.catalog.option.some(
        (o) => o.id === id && Object.keys(o.gameinfo).length,
      )
    )
      enabled.add("gameinfo");
  } else {
    enabled.delete(id);
    if (id === "gameinfo")
      for (const o of data.catalog.option)
        if (Object.keys(o.gameinfo).length) enabled.delete(o.id);
  }
  return { ...s, enabled: [...enabled] };
}

function factor(value?: string | null) {
  const n = Number.parseFloat(value?.replace("−", "-") ?? "");
  return Number.isFinite(n) ? 1 + n / 100 : 1;
}

export function estimate(data: CompLockData, s: Selection) {
  const { base, option, est_scale: scale } = data.catalog;
  let count = 0;
  const main = { avg: 1, low: 1 };
  const extra = { avg: 1, low: 1 };
  const metrics: ("avg" | "low")[] = ["avg", "low"];
  for (const item of [...base, ...option]) {
    if (!s.enabled.includes(item.id)) continue;
    const choice = item.choice.find((c) => c.id === s.choices[item.id]);
    const standard = item.choice.find((c) => c.default);
    let changed = false;
    for (const key of metrics) {
      const raw = factor(
        key === "avg" ? (item.est_avg ?? item.avg) : (item.est_low ?? item.low),
      );
      let multiplier = raw;
      if (base.includes(item)) {
        main[key] *= raw;
        multiplier = choice ? factor(choice[key]) / factor(standard?.[key]) : 1;
      } else if (choice?.avg || choice?.low) multiplier = factor(choice[key]);
      extra[key] *= multiplier;
      if (multiplier !== 1) changed = true;
    }
    if (changed) count++;
  }
  const weight =
    scale.n > 1 ? Math.min(1, Math.max(0, count - 1) / (scale.n - 1)) : 0;
  const gain = (key: "avg" | "low") =>
    (
      (main[key] * extra[key] ** (1 + (scale[key] - 1) * weight) - 1) *
      100
    ).toFixed(1);
  return { avg: gain("avg"), low: gain("low") };
}

export function planChanges(
  data: CompLockData,
  selection: Selection,
  localMods: LocalMod[],
  configId: string | undefined,
  only?: string,
  remove = false,
) {
  const active = configId?.startsWith("complock:") ?? false;
  const next = engine(data, selection);
  // An individual edit must preserve global settings supplied by other profiles.
  if (next && only && active && configId) {
    const [, , , hud, options] = configId.split(":");
    if (only !== "hud" && hud) next.hud = hud;
    const previous = new Set(options?.split("."));
    next.options = data.catalog.option
      .filter((item) =>
        item.id === only
          ? next.options.includes(item.id)
          : previous.has(item.id) && Object.keys(item.gameinfo).length > 0,
      )
      .map((item) => item.id);
  }
  const items = [...data.catalog.base, ...data.catalog.option];
  const targets = items.filter(
    (item) =>
      !only ||
      item.id === only ||
      (!next &&
        !!item.pak &&
        Object.keys(item.gameinfo).length > 0 &&
        only === "gameinfo"),
  );
  const writeEngine =
    !only ||
    only === "gameinfo" ||
    targets.some((item) => Object.keys(item.gameinfo).length > 0) ||
    (only === "hud" && active);
  const mods = localMods.filter((mod) => component(mod));
  const outdated = mods.filter((mod) => {
    const item = targets.find((o) => o.id === component(mod));
    return (
      remove ||
      (item &&
        mod.status === ModStatus.Installed &&
        (mod.missingVpks?.length ||
          !selection.enabled.includes(item.id) ||
          sourceFor(item, selection, data) !== mod.installSource))
    );
  });
  const wanted = targets.filter(
    (item) =>
      selection.enabled.includes(item.id) && packageFor(item, selection),
  );

  return { next, writeEngine, mods, outdated, wanted };
}
