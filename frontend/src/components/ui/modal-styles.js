export const modalOverlay = "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 bg-foreground/30 backdrop-blur-[2px]"

export const modalSurface = "bg-card data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-[20px] border border-border p-6 shadow-[var(--shadow-card)] duration-200 sm:max-w-lg"

export const modalTitle = "font-display text-xl leading-snug text-foreground"
