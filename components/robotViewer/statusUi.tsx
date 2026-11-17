// Small presentational pieces shared by the robot viewer page and its monitor panel.

export const card =
  'rounded-lg border border-slate-200/50 dark:border-white/5 bg-white/40 dark:bg-slate-900/30 ring-1 ring-inset ring-slate-200/20 dark:ring-white/5';

export type Tone = 'ok' | 'warn' | 'error' | 'idle';

export const toneClass: Record<Tone, string> = {
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  error: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
  idle: 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20',
};

export const dotClass: Record<Tone, string> = {
  ok: 'bg-emerald-500',
  warn: 'bg-amber-500',
  error: 'bg-red-500',
  idle: 'bg-slate-400',
};

export function Badge({ tone, label, value }: { tone: Tone; label: string; value: string }) {
  return (
    <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs ${toneClass[tone]}`}>
      <span className={`w-2 h-2 rounded-full ${dotClass[tone]}`} />
      <span className="font-medium">{label}:</span>
      <span>{value}</span>
    </div>
  );
}
