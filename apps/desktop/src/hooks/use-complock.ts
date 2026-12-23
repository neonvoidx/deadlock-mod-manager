import { RuntimeError } from "@deadlock-mods/common/client-errors";
import { toast } from "@deadlock-mods/ui/components/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "@/components/providers/alert-dialog";
import { planChanges, packageFor, sourceFor } from "@/lib/complock/selection";
import type { Selection } from "@/lib/complock/types";
import { ModCategory } from "@/lib/constants";
import { getErrorMessage } from "@/lib/errors";
import { invokeGuarded } from "@/lib/game-guard";
import { perfQueryKeys } from "@/lib/performance/query-keys";
import { usePersistedStore } from "@/lib/store";
import type { CompLockData } from "@/types/generated/CompLockData";
import type { PerfStatus } from "@/types/generated/PerfStatus";
import { ModStatus, type LocalMod } from "@/types/mods";
import { useInstallAction } from "./use-install-action";
import { useModProcessor } from "./use-mod-processor";
import useUninstall from "./use-uninstall";

export function useCompLock(data: CompLockData, status: PerfStatus) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const { processMod } = useModProcessor();
  const { performInstall } = useInstallAction();
  const { uninstall } = useUninstall();
  const client = useQueryClient();
  const [progress, setProgress] = useState("");
  const canceled = useRef(false);
  const download = useRef<string | null>(null);
  const mutation = useMutation({
    mutationKey: ["complock-apply"],
    scope: { id: "complock" },
    networkMode: "always",
    mutationFn: async ({
      selection,
      only,
      remove,
    }: {
      selection: Selection;
      only?: string;
      remove?: boolean;
    }) => {
      const state = usePersistedStore.getState;
      const profile = state().activeProfileId;
      const revision = state().profileSyncRevisions[profile];
      const desired = status.desired;
      const active =
        desired && desired.request.configId.startsWith("complock:");
      const { next, writeEngine, mods, outdated, wanted } = planChanges(
        data,
        selection,
        state().localMods,
        desired?.request.configId,
        only,
        remove,
      );
      const summary = wanted.map(
        (item) =>
          item.choice.find((choice) => choice.id === selection.choices[item.id])
            ?.title ?? item.title,
      );
      if (writeEngine && next) {
        summary.push(
          `gameinfo.gi (${t("complock.ratio")} ${next.ratio === "0" ? t("complock.stock") : next.ratio})`,
        );
        for (const option of data.catalog.option)
          if (next.options.includes(option.id) && !option.pak)
            summary.push(option.title);
      }
      const warning =
        writeEngine && next && !active
          ? !desired
            ? t("complock.global")
            : t("complock.suspend", {
                name: desired.request.name,
              })
          : writeEngine && !next && active
            ? t("complock.restore")
            : "";
      if (
        !(await confirm({
          title: t(remove ? "complock.remove" : "complock.review"),
          body: [
            warning,
            summary.join(", "),
            outdated.length
              ? t("complock.affected", {
                  names: outdated.map((m) => m.name).join(", "),
                })
              : "",
            wanted.length ? t("complock.compatibility") : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
          actionButton: t(remove ? "complock.remove" : "complock.apply"),
          cancelButton: t("complock.cancel"),
        }))
      )
        return false;
      const check = () => {
        if (state().activeProfileId !== profile)
          throw new RuntimeError(t("complock.profileChanged"));
      };
      const find = (id: string) =>
        state().localMods.find((m) => m.remoteId === id);
      const enable = async (mod: LocalMod) => {
        check();
        await performInstall(mod, { refuseIfGameRunning: true });
        check();
        if (find(mod.remoteId)?.status !== ModStatus.Installed)
          throw new RuntimeError(t("complock.failed"));
      };
      const disable = async (mod: LocalMod) => {
        check();
        if (!(await uninstall(mod, false)))
          throw new RuntimeError(t("complock.failed"));
      };
      const purge = async (id: string) => {
        check();
        const keepDownload = Object.values(state().profiles).some(
          (other) =>
            other.id !== profile &&
            other.mods.some((mod) => mod.remoteId === id),
        );
        await invokeGuarded("purge_mod", {
          modId: id,
          vpks: [],
          profileFolder: state().getActiveProfile()?.folderName ?? null,
          keepDownload,
        });
        state().removeMod(id, profile);
      };
      const staged = new Map<string, string>();
      const undo: Array<() => Promise<void>> = [];
      let locked = false;
      let committed = false;
      canceled.current = false;
      try {
        for (const item of wanted) {
          const pak = packageFor(item, selection);
          if (
            !pak ||
            mods.some(
              (m) =>
                m.installSource === sourceFor(item, selection, data) &&
                !m.missingVpks?.length,
            )
          )
            continue;
          setProgress(item.title);
          download.current = crypto.randomUUID();
          const path = await invoke<string>("complock_stage", {
            requestId: download.current,
            revision: data.catalog.revision,
            pak,
          });
          download.current = null;
          staged.set(item.id, path);
          if (canceled.current) return false;
        }
        setProgress("");
        check();
        if (
          state().profileSyncRevisions[profile] !== revision ||
          state().isSwitching ||
          state().isSyncingProfiles ||
          state().profileReinstall ||
          state().applyingCompLock
        )
          throw new RuntimeError(t("complock.profileChanged"));
        usePersistedStore.setState({ applyingCompLock: true });
        locked = true;
        for (const mod of outdated) {
          if (mod.status !== ModStatus.Installed) continue;
          await disable(mod);
          undo.unshift(() => enable({ ...mod, status: ModStatus.Downloaded }));
        }
        for (const item of wanted) {
          check();
          const installSource = sourceFor(item, selection, data);
          const path = staged.get(item.id);
          if (!installSource) continue;
          let mod = mods.find(
            (m) => m.installSource === installSource && !m.missingVpks?.length,
          );
          if (path) {
            const id = await processMod(
              {
                name: t("complock.modName", { name: item.title }),
                author: "HoppCX & jcStani",
                description: item.text,
                link: "https://deadlockconfig.com/",
                installSource,
              },
              ModCategory.OTHER_MISC,
              { kind: "staged", path, fileName: `${item.id}.vpk` },
              {
                announce: false,
                onAllocated: (id) => undo.unshift(() => purge(id)),
              },
            );
            mod = id ? find(id) : undefined;
          }
          if (!mod) throw new RuntimeError(t("complock.failed"));
          if (mod.status === ModStatus.Installed) continue;
          const id = mod.remoteId;
          await enable(mod);
          if (!path)
            undo.unshift(async () => {
              const current = find(id);
              if (current) await disable(current);
            });
        }
        check();
        if (writeEngine && next)
          await invokeGuarded("complock_apply", {
            selection: next,
            expected: desired?.appliedAt ?? null,
          });
        else if (writeEngine && active)
          await invokeGuarded("complock_restore", {
            expected: desired.appliedAt,
          });
        committed = true;
        for (const mod of outdated) await purge(mod.remoteId);
      } catch (error) {
        if (committed) {
          toast.warning(t("complock.cleanup"));
          return "appliedWithWarnings";
        }
        if (canceled.current && !locked) return false;
        let failed = false;
        for (const revert of undo) {
          try {
            await revert();
          } catch {
            failed = true;
          }
        }
        if (failed) throw new RuntimeError(t("complock.recovery"));
        throw error;
      } finally {
        download.current = null;
        if (locked) usePersistedStore.setState({ applyingCompLock: false });
        setProgress("");
        await Promise.allSettled(
          [...staged.values()].map((path) =>
            invoke("finish_source_install", { path }),
          ),
        );
      }
      return true;
    },
    onError: (error) =>
      toast.error(t("complock.failed"), {
        description: getErrorMessage(error),
      }),
    onSuccess: (done) => {
      if (done === true) toast.success(t("complock.done"));
    },
    onSettled: () => client.invalidateQueries({ queryKey: perfQueryKeys.all }),
    meta: { skipGlobalErrorHandler: true },
  });
  return {
    mutation,
    progress,
    cancel: () => {
      canceled.current = true;
      if (download.current)
        void invoke("complock_cancel", { requestId: download.current });
    },
  };
}
