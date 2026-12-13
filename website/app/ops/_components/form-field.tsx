import type { ReactNode } from "react";

const LABEL_TEXT = "mb-1 block text-xs uppercase tracking-[0.3em] text-builder-muted";

/**
 * A labelled form control. Without `htmlFor` the label wraps the control, so
 * the two are tied together for screen readers and a click on the label text
 * focuses the control. Pass `htmlFor` (and give the control that id) when the
 * field holds more than one control. Pass `group` when the field's content has
 * its own label (a checkbox with its caption): a label must not sit inside
 * another label, so the heading becomes the legend of a group instead.
 */
export default function FormField({
  label,
  htmlFor,
  group = false,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  group?: boolean;
  children: ReactNode;
  className?: string;
}) {
  if (group) {
    return (
      <fieldset className={["min-w-0", className].filter(Boolean).join(" ")}>
        <legend className={LABEL_TEXT}>{label}</legend>
        {children}
      </fieldset>
    );
  }
  if (htmlFor) {
    return (
      <div className={className}>
        <label htmlFor={htmlFor} className={LABEL_TEXT}>
          {label}
        </label>
        {children}
      </div>
    );
  }
  return (
    <label className={["block", className].filter(Boolean).join(" ")}>
      <span className={LABEL_TEXT}>{label}</span>
      {children}
    </label>
  );
}
