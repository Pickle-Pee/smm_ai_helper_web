"use client";

import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input, type FieldControlProps } from "@/components/ui/Form";
import styles from "./PasswordInput.module.css";

type Props = FieldControlProps & {
  name: "password" | "current_password" | "new_password";
  autoComplete: "current-password" | "new-password";
  maxLength?: number;
  required?: boolean;
};

export function PasswordInput(props: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const label = { password: "пароль", current_password: "текущий пароль", new_password: "новый пароль" }[props.name];
  const action = (visible ? "Скрыть " : "Показать ") + label;

  useEffect(() => {
    const form = input.current?.form;
    const mask = () => setVisible(false);
    const onVisibilityChange = () => { if (document.hidden) mask(); };
    form?.addEventListener("reset", mask);
    form?.addEventListener("submit", mask);
    window.addEventListener("pagehide", mask);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      form?.removeEventListener("reset", mask);
      form?.removeEventListener("submit", mask);
      window.removeEventListener("pagehide", mask);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return (
    <div className={styles.row} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
    }}>
      <Input {...props} ref={input} data-password="" type={visible ? "text" : "password"}
        autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button type="button" className={styles.toggle} aria-controls={props.id} aria-label={action}
        title={action} onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setVisible(value => !value);
        }}>
        {visible ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
      </button>
    </div>
  );
}
