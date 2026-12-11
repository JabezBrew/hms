import X from 'lucide-react/dist/esm/icons/x.js';
import * as React from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function SlideOver({ open, onClose, title, header, children, className }) {
    const slideOverRef = React.useRef(null)
    const previousActiveElement = React.useRef(null)

    // Handle escape key to close and focus management
    React.useEffect(() => {
        const handleEscape = (e) => {
            if (e.key === "Escape") onClose()
        }
        if (open) {
            // Store the previously focused element
            previousActiveElement.current = document.activeElement
            document.addEventListener("keydown", handleEscape)
            document.body.style.overflow = "hidden"
            // Focus the slide-over when it opens
            setTimeout(() => {
                slideOverRef.current?.focus()
            }, 100)
        }
        return () => {
            document.removeEventListener("keydown", handleEscape)
            document.body.style.overflow = "unset"
            // Restore focus when closing
            if (previousActiveElement.current) {
                previousActiveElement.current.focus()
            }
        }
    }, [open, onClose])

    return (
        <>
            {/* Backdrop */}
            <div
                className={cn(
                    "fixed inset-0 bg-foreground/25 backdrop-blur-[2px] z-50 transition-opacity duration-300",
                    open ? "opacity-100" : "opacity-0 pointer-events-none"
                )}
                onClick={onClose}
                aria-hidden="true"
            />

            {/* Drawer */}
            <dialog
                ref={slideOverRef}
                open={open}
                aria-labelledby="slideover-title"
                tabIndex={-1}
                className={cn(
                    "fixed inset-y-0 left-auto right-0 z-50 m-0 h-auto max-h-none w-full max-w-none p-0 sm:w-[500px] bg-card border-0 border-l border-border shadow-[var(--shadow-card)] transform transition-transform duration-300 ease-in-out focus:outline-none",
                    open ? "translate-x-0" : "translate-x-full",
                    className
                )}
            >
                <div className="flex flex-col h-full">
                    {header ? (
                        header
                    ) : (
                        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
                            <h2 id="slideover-title" className="font-display text-xl text-foreground">{title}</h2>
                            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close panel">
                                <X className="size-4" aria-hidden="true" />
                                <span className="sr-only">Close</span>
                            </Button>
                        </div>
                    )}
                    <div className="flex-1 overflow-y-auto p-4">
                        {children}
                    </div>
                </div>
            </dialog>
        </>
    )
}
