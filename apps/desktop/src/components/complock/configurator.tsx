import { Button } from "@deadlock-mods/ui/components/button";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useCompLock } from "@/hooks/use-complock";
import { useActiveProfileFolder } from "@/hooks/use-mod-health";
import { useProfileConflicts } from "@/hooks/use-profile-conflicts";
import {
  component,
  defaults,
  estimate,
  installed,
  packageFor,
  sourceFor,
  toggle,
} from "@/lib/complock/selection";
import type { Selection } from "@/lib/complock/types";
import { formatSize } from "@/lib/utils";
import { usePersistedStore } from "@/lib/store";
import type { CompLockData } from "@/types/generated/CompLockData";
import type { PerfStatus } from "@/types/generated/PerfStatus";
import { OptionCard } from "./option-card";

export function Configurator({
  data,
  status,
}: {
  data: CompLockData;
  status: PerfStatus;
}) {
  const { t } = useTranslation();
  const mods = usePersistedStore((s) => s.localMods);
  const folder = useActiveProfileFolder();
  const { catalog } = data;
  const conflict = useProfileConflicts(status.gamePathSet);
  const external = useQuery({
    queryKey: ["complock-external", folder, catalog.revision],
    queryFn: () =>
      invoke<string[]>("complock_external", {
        profileFolder: folder,
        revision: catalog.revision,
      }),
    enabled: status.gamePathSet,
    networkMode: "always",
  });
  const [draft, setDraft] = useState<Selection | null>(null);
  const [filter, setFilter] = useState("all");
  const { mutation, progress, cancel } = useCompLock(data, status);
  const config = status.desired?.request.configId;
  const current = installed(data, mods, config);
  const managed = mods.filter((mod) => component(mod));
  const hasPack = managed.length > 0 || current.enabled.length > 0;
  const selection = draft ?? (hasPack ? current : defaults(data));
  const items = [...catalog.base, ...catalog.option];
  const selected = items.filter((o) => selection.enabled.includes(o.id));
  const size = selected.reduce(
    (sum, o) => sum + (data.sizes[packageFor(o, selection) ?? ""] ?? 0),
    0,
  );
  const fps = estimate(data, selection);
  const conflicts =
    conflict.data?.conflicts.filter((c) =>
      managed.some((m) => [c.winner, c.loser].includes(m.remoteId)),
    ) ?? [];
  const name = (id: string) => mods.find((m) => m.remoteId === id)?.name ?? id;
  const busy = useIsMutating({ mutationKey: ["complock-apply"] }) > 0;
  const apply = (next: Selection, only?: string, remove = false) =>
    mutation.mutate(
      { selection: next, only, remove },
      {
        onSuccess: (done) => {
          if (done) setDraft(null);
        },
      },
    );
  return (
    <>
      {config?.startsWith("complock:") && (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-sm'>
          <span>
            {t("complock.running", { revision: config.split(":")[1] })}
          </span>
          <Button
            size='sm'
            variant='outline'
            disabled={busy || !status.gamePathSet}
            onClick={() =>
              apply(toggle(data, current, "gameinfo", false), "gameinfo")
            }>
            {t("complock.turnOff")}
          </Button>
        </div>
      )}
      <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-sm'>
        <div>
          <div className='text-xs text-muted-foreground'>
            {t("complock.estimate")}
          </div>
          <strong className='text-lg text-primary tabular-nums'>
            {t("complock.gains", fps)}
          </strong>
        </div>
        <span>
          {t("complock.selected", {
            count: selected.length,
            size: formatSize(size),
          })}
        </span>
        <Button
          disabled={busy}
          variant='outline'
          size='sm'
          onClick={() => setDraft(defaults(data))}>
          {t("complock.reset")}
        </Button>
      </div>
      <div className='flex flex-wrap gap-1'>
        {["all", "base", "effects", "physics"].map((group) => (
          <Button
            key={group}
            size='sm'
            variant={filter === group ? "secondary" : "ghost"}
            onClick={() => setFilter(group)}>
            {t(`complock.filters.${group}`)}
          </Button>
        ))}
      </div>
      <div className='min-h-0 flex-1 space-y-3 overflow-y-auto pb-2'>
        <div className='space-y-1 text-sm text-muted-foreground'>
          <p>
            {t("complock.compatibility")}{" "}
            <Link className='text-primary underline' to='/my-mods'>
              {t("navigation.myMods")}
            </Link>
          </p>
          {selection.enabled.includes("gameinfo") && (
            <p>{t("complock.global")}</p>
          )}
          {external.data?.length ? (
            <p className='text-amber-400'>
              {t("complock.external", { files: external.data.join(", ") })}
            </p>
          ) : null}
          {external.isError && <p>{t("complock.scanError")}</p>}
          {!status.gamePathSet && (
            <p className='text-amber-400'>{t("complock.missingGame")}</p>
          )}
          {status.foreign.length > 0 && (
            <p className='text-amber-400'>{t("complock.foreign")}</p>
          )}
          {conflicts.map((c) => (
            <p className='text-amber-400' key={c.winner + c.loser}>
              {t("complock.conflict", {
                winner: name(c.winner),
                loser: name(c.loser),
              })}
            </p>
          ))}
        </div>
        <fieldset className='space-y-3' disabled={busy}>
          {items.map((item) => {
            const group =
              item.group === "effects"
                ? "effects"
                : item.group === "physics" || item.group === "visibility"
                  ? "physics"
                  : "base";
            if (filter !== "all" && filter !== group) return null;
            const update =
              item.id === "gameinfo"
                ? config?.split(":")[1] !== String(catalog.revision)
                : !!item.pak || item.choice.some((c) => c.pak)
                  ? !managed.some(
                      (m) => m.installSource === sourceFor(item, current, data),
                    )
                  : false;
            return (
              <OptionCard
                key={item.id}
                item={item}
                selection={selection}
                disabled={!status.gamePathSet}
                installed={current.enabled.includes(item.id)}
                update={update}
                change={(s) => setDraft(toggle(data, s, item.id, true))}
                toggle={(on) => setDraft(toggle(data, selection, item.id, on))}
                apply={(on) =>
                  apply(
                    toggle(
                      data,
                      {
                        ...current,
                        ratio:
                          item.id === "gameinfo"
                            ? selection.ratio
                            : current.ratio,
                        choices: {
                          ...current.choices,
                          [item.id]: selection.choices[item.id] ?? "",
                        },
                      },
                      item.id,
                      on,
                    ),
                    item.id,
                  )
                }
              />
            );
          })}
        </fieldset>
      </div>
      <footer className='flex items-center justify-between gap-3 border-t py-3'>
        <Button
          variant='ghost'
          disabled={!hasPack || busy || !status.gamePathSet}
          onClick={() => apply({ ...selection, enabled: [] }, undefined, true)}>
          {t("complock.remove")}
        </Button>
        {progress ? (
          <Button variant='outline' onClick={cancel}>
            {t("complock.cancelDownload", { name: progress })}
          </Button>
        ) : (
          <Button
            disabled={
              busy || (!hasPack && !selected.length) || !status.gamePathSet
            }
            onClick={() => apply(selection)}>
            {t(busy ? "complock.applying" : "complock.applySelection")}
          </Button>
        )}
      </footer>
    </>
  );
}
