import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: 'default' | 'warning' | 'danger' | 'success';
}

export function Badge({ className, tone = 'default', ...props }: BadgeProps) {
  const tones = {
    default: 'bg-slate-100 text-slate-800 border-slate-300',
    warning: 'bg-amber-50 text-amber-900 border-amber-300',
    danger: 'bg-red-50 text-red-900 border-red-300',
    success: 'bg-emerald-50 text-emerald-900 border-emerald-300',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
