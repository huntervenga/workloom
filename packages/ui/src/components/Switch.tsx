import type { ComponentPropsWithRef } from 'react';
import { cn } from '../cn';

export interface SwitchProps extends Omit<ComponentPropsWithRef<'button'>, 'type' | 'role' | 'aria-checked' | 'onChange'> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/**
 * An on/off switch for a setting that takes effect when the form is sent. Name it with a wrapping `<label>` (clicking the
 * text toggles it too) or with `aria-label`. Space and Enter toggle it like any button.
 */
export function Switch({ checked, onCheckedChange, className, onClick, ...props }: SwitchProps) {
  return (
    <button
      {...props}
      type="button"
      role="switch"
      aria-checked={checked}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-accent' : 'bg-line-strong',
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onCheckedChange(!checked);
      }}
    >
      {/* White in every theme, like the text of a primary button: dark themes turn `bg-white` into the surface colour. */}
      <span
        aria-hidden="true"
        className={cn('pointer-events-none inline-block size-4 rounded-full bg-current text-white shadow-xs transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')}
      />
    </button>
  );
}
