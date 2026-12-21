import { Toaster as Sonner } from "sonner";
import { useTheme } from "@/components/theme-provider";
import { UI_Z_INDEX } from "./zIndex";

const Toaster = ({
  ...props
}) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme}
      className={`toaster group ${UI_Z_INDEX.TOAST}`}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)"
        }
      }
      {...props} />
  );
}

export { Toaster }
