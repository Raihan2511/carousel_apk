// A button that is an icon (optionally with a short caption under it), at
// least 44×44 px. `label` is always the accessible name; `showLabel` also
// prints it, for toolbars.

import type { ButtonHTMLAttributes } from "react";

import { Icon, type IconName } from "./icons";
import "./ui.css";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  label: string;
  showLabel?: boolean;
  tone?: "default" | "accent" | "danger";
  /** Shown as selected (e.g. the open tool). */
  active?: boolean;
}

export function IconButton({
  icon,
  label,
  showLabel = false,
  tone = "default",
  active = false,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const classes = ["icon-btn", `tone-${tone}`, active && "active", className].filter(Boolean).join(" ");
  return (
    <button {...rest} type={type} className={classes} aria-label={label} title={label} aria-pressed={active || undefined}>
      <Icon name={icon} />
      {showLabel && <span className="icon-btn-label">{label}</span>}
    </button>
  );
}
