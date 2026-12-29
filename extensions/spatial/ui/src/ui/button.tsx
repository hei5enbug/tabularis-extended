import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./icons";

type NativeProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children" | "className">;

export function IconButton({ icon, label, ...props }: NativeProps & { icon: IconName; label: string }) {
  return <button type="button" className="spatial-icon-button" aria-label={label} title={label} {...props}><Icon name={icon} /></button>;
}

export function TextButton({ icon, tone = "soft", children, ...props }: NativeProps & { icon?: IconName; tone?: "soft" | "primary" | "plain"; children: ReactNode }) {
  return <button type="button" className={`spatial-button spatial-button-${tone}`} {...props}>{icon ? <Icon name={icon} /> : null}<span>{children}</span></button>;
}
