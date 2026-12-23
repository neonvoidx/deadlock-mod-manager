import { Button } from "@deadlock-mods/ui/components/button";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { Configurator } from "@/components/complock/configurator";
import { usePerfStatus } from "@/hooks/performance/use-perf-queries";
import { useConfirm } from "@/components/providers/alert-dialog";
import { invokeGuarded } from "@/lib/game-guard";
import { perfQueryKeys } from "@/lib/performance/query-keys";
import { usePersistedStore } from "@/lib/store";
import type { CompLockData } from "@/types/generated/CompLockData";

export default function CompLock() {
  const { t } = useTranslation();
  const profile = usePersistedStore((s) => s.activeProfileId);
  const status = usePerfStatus();
  const pack = useQuery({
    queryKey: ["complock"],
    networkMode: "always",
    queryFn: () => invoke<CompLockData>("complock_catalog"),
    refetchOnWindowFocus: false,
    retry: false,
  });
  const catalog = pack.data?.catalog;
  const desired = status.data?.desired;
  const active = desired?.request.configId;
  const applying = useIsMutating({ mutationKey: ["complock-apply"] }) > 0;
  const confirm = useConfirm();
  const client = useQueryClient();
  const restore = useMutation({
    mutationKey: ["complock-apply"],
    networkMode: "always",
    scope: { id: "complock" },
    mutationFn: async () => {
      if (
        desired &&
        (await confirm({
          title: t("complock.turnOff"),
          body: [t("complock.restore"), t("complock.restoreOnly")].join("\n\n"),
          actionButton: t("complock.turnOff"),
          cancelButton: t("complock.cancel"),
        }))
      ) {
        await invokeGuarded("complock_restore", {
          expected: desired.appliedAt,
        });
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: perfQueryKeys.all }),
  });
  return (
    <div className='flex h-full min-h-0 flex-col gap-3 overflow-hidden px-5 pt-5'>
      <header className='flex flex-wrap items-center justify-between gap-2'>
        <div>
          <h1 className='text-2xl font-semibold'>{t("navigation.complock")}</h1>
          <div className='flex flex-wrap gap-3 text-xs text-muted-foreground'>
            <button
              className='hover:underline'
              onClick={() => void openUrl("https://deadlockconfig.com/")}>
              HoppCX &amp; jcStani ↗
            </button>
            <button
              className='hover:underline'
              onClick={() =>
                void openUrl("https://deadlockconfig.com/docs/hpbars/")
              }>
              {t("complock.hp")} ↗
            </button>
            <button
              className='hover:underline'
              onClick={() =>
                void openUrl("https://deadlockconfig.com/docs/hitsound/")
              }>
              {t("complock.sound")} ↗
            </button>
          </div>
        </div>
        <div className='flex items-center gap-3 text-xs text-muted-foreground'>
          {catalog &&
            t("complock.version", {
              game: catalog.game,
              revision: String(catalog.revision),
            })}
          <Button
            size='sm'
            variant='outline'
            disabled={applying || pack.isFetching}
            onClick={() => {
              void pack.refetch();
              void status.refetch();
            }}>
            {t(pack.isFetching ? "complock.checking" : "complock.check")}
          </Button>
        </div>
      </header>
      {pack.isError && !pack.data && active?.startsWith("complock:") && (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-sm'>
          <span>
            {t("complock.running", { revision: active.split(":")[1] })}
          </span>
          <Button
            size='sm'
            variant='outline'
            disabled={applying}
            onClick={() => restore.mutate()}>
            {t("complock.turnOff")}
          </Button>
        </div>
      )}
      {catalog?.cached && (
        <p role='status' className='text-sm text-amber-400'>
          {t("complock.cached")}
        </p>
      )}
      {(pack.isError || status.isError) && (
        <p role='alert'>{t("complock.unavailable")}</p>
      )}
      {pack.data && status.data && (
        <Configurator
          key={`${profile}-${pack.data.catalog.revision}`}
          data={pack.data}
          status={status.data}
        />
      )}
    </div>
  );
}
