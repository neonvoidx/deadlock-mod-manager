import { Button } from "@deadlock-mods/ui/components/button";
import { Switch } from "@deadlock-mods/ui/components/switch";
import { useTranslation } from "react-i18next";
import type { Selection } from "@/lib/complock/types";
import type { CompLockItem } from "@/types/generated/CompLockItem";

interface Props {
  item: CompLockItem;
  selection: Selection;
  disabled: boolean;
  installed: boolean;
  update: boolean;
  change: (s: Selection) => void;
  toggle: (on: boolean) => void;
  apply: (on: boolean) => void;
}

export function OptionCard({
  item,
  selection,
  disabled,
  installed,
  update,
  change,
  toggle,
  apply,
}: Props) {
  const { t } = useTranslation();
  const on = selection.enabled.includes(item.id);
  const choice = item.choice.find((c) => c.id === selection.choices[item.id]);
  const fov = item.fov;
  const ratio = Number(selection.ratio) || 16 / 9;
  const degrees = Math.round((2 * Math.atan(0.75 * ratio) * 180) / Math.PI);
  const preview =
    fov?.src ?? choice?.clip?.poster ?? (on ? item.after : item.before);
  return (
    <section className='rounded-lg border bg-card p-4'>
      <div className='flex items-center gap-3'>
        <Switch aria-label={item.title} checked={on} onCheckedChange={toggle} />
        <h2 className='font-semibold'>{item.title}</h2>
        {installed && (
          <span className='text-xs text-primary'>
            {t(update ? "complock.update" : "complock.installed")}
          </span>
        )}
        <span className='ml-auto text-xs text-muted-foreground'>
          {item.avg}
        </span>
        <Button
          size='sm'
          disabled={disabled}
          variant='outline'
          onClick={() => apply(!installed || on)}>
          {t(
            installed
              ? on
                ? "complock.apply"
                : "complock.removeOne"
              : "complock.install",
          )}
        </Button>
      </div>
      <div className='mt-3 flex flex-wrap items-center gap-4'>
        {preview?.startsWith("/docs/img/") && (
          <div className='relative w-64 overflow-hidden rounded bg-background'>
            <img
              loading='lazy'
              className='aspect-video w-full object-cover'
              src={`https://deadlockconfig.com${preview}`}
              alt={item.title}
            />
            {fov && (
              <div
                className='absolute inset-y-0 left-1/2 -translate-x-1/2 border-x border-dashed border-primary shadow-[0_0_0_200px_#0007]'
                style={{ width: `${(ratio / fov.to) * 100}%` }}
              />
            )}
          </div>
        )}
        <div className='min-w-56 flex-1 space-y-2'>
          <p className='text-sm text-muted-foreground'>{item.text}</p>
          {item.warn && <p className='text-sm text-amber-400'>{item.warn}</p>}
          {fov && (
            <>
              <label
                className='flex items-center justify-between text-sm'
                htmlFor='complock-fov'>
                {t("complock.fov")}
                <span className='font-mono'>
                  {degrees}° ({selection.ratio})
                </span>
              </label>
              <input
                id='complock-fov'
                className='w-full accent-primary'
                type='range'
                min={0}
                max={Math.round((fov.to - fov.from) / fov.by) + 1}
                value={
                  selection.ratio === "0"
                    ? 0
                    : Math.round((ratio - fov.from) / fov.by) + 1
                }
                onChange={(event) => {
                  const step = event.target.valueAsNumber;
                  change({
                    ...selection,
                    ratio: step
                      ? (fov.from + (step - 1) * fov.by).toFixed(2)
                      : "0",
                  });
                }}
              />
              <div className='flex flex-wrap gap-2'>
                <input
                  type='number'
                  className='w-20 rounded-md border bg-background px-2 text-sm'
                  aria-label={t("complock.ratio")}
                  key={selection.ratio}
                  defaultValue={selection.ratio === "0" ? "" : selection.ratio}
                  placeholder={t("complock.stock")}
                  min={fov.from}
                  max={fov.to}
                  step={fov.by}
                  onBlur={(event) => {
                    const input = event.currentTarget;
                    if (input.validity.valid && input.value)
                      change({
                        ...selection,
                        ratio: input.valueAsNumber.toFixed(2),
                      });
                    else
                      input.value =
                        selection.ratio === "0" ? "" : selection.ratio;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />

                {["0", fov.default, fov.to.toFixed(2)].map((value) => (
                  <Button
                    size='sm'
                    variant={
                      Number(value) === Number(selection.ratio)
                        ? "default"
                        : "outline"
                    }
                    key={value}
                    onClick={() => change({ ...selection, ratio: value })}>
                    {value === "0"
                      ? t("complock.stock")
                      : value === fov.default
                        ? "CompLock"
                        : t("complock.widest")}
                  </Button>
                ))}
              </div>
            </>
          )}
          {item.choice.length > 0 && (
            <div className='flex flex-wrap gap-2'>
              {item.choice.map((c) => (
                <Button
                  key={c.id}
                  aria-pressed={choice === c}
                  size='sm'
                  variant={choice === c ? "default" : "outline"}
                  onClick={() =>
                    change({
                      ...selection,
                      choices: { ...selection.choices, [item.id]: c.id },
                    })
                  }>
                  {c.title}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
