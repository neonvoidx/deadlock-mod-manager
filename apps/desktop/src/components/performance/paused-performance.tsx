import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@deadlock-mods/ui/components/tabs";
import { Link } from "react-router";
import { usePerfConfigList } from "@/hooks/performance/use-perf-config-list";
import { useTranslation } from "react-i18next";
import { HistoryTab } from "@/components/performance/history-tab";

export function PausedPerformance() {
  const { t } = useTranslation();
  const { items } = usePerfConfigList();
  return (
    <div className='space-y-4 overflow-y-auto p-6'>
      <h1 className='text-2xl font-semibold'>{t("performance.title")}</h1>
      <div className='rounded-md border bg-card p-4'>
        <h2 className='font-semibold'>{t("complock.active")}</h2>
        <p className='my-2 text-muted-foreground'>{t("complock.paused")}</p>
        <Link className='text-primary underline' to='/complock'>
          {t("complock.manage")}
        </Link>
      </div>
      <Tabs defaultValue='configs'>
        <TabsList>
          <TabsTrigger value='configs'>
            {t("performance.tabs.configs")}
          </TabsTrigger>
          <TabsTrigger value='history'>
            {t("performance.tabs.history")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value='configs'>
          <ul className='divide-y rounded-md border bg-card'>
            {items.map((item) => (
              <li key={item.configId} className='px-4 py-3 text-sm'>
                {item.name}
              </li>
            ))}
          </ul>
        </TabsContent>
        <TabsContent value='history'>
          <HistoryTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
