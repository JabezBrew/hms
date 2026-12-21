import Check from 'lucide-react/dist/esm/icons/check.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const SYSTEMS = [
    "Constitutional",
    "Eyes",
    "ENT",
    "Cardiovascular",
    "Respiratory",
    "Gastrointestinal",
    "Genitourinary",
    "Musculoskeletal",
    "Skin",
    "Neurological",
    "Psychiatric",
    "Endocrine",
    "Hematologic/Lymphatic",
    "Allergic/Immunologic"
]

export function ReviewOfSystems() {
    // State: 'normal' | 'abnormal' | null (not asked)
    const [status, setStatus] = useState({})

    const toggleStatus = (system, newStatus) => {
        setStatus(prev => ({
            ...prev,
            [system]: prev[system] === newStatus ? null : newStatus
        }))
    }

    const markAllNormal = () => {
        const newStatus = {}
        SYSTEMS.forEach(s => newStatus[s] = 'normal')
        setStatus(newStatus)
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">Select normal or abnormal for each system reviewed.</p>
                <Button variant="outline" size="sm" onClick={markAllNormal}>
                    Mark All Normal
                </Button>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-2">
                {SYSTEMS.map(system => (
                    <div key={system} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border bg-card hover:bg-accent/50 transition-colors">
                        <span className="text-sm font-medium [overflow-wrap:anywhere]">{system}</span>
                        <div className="flex items-center gap-1">
                            <Button
                                variant="ghost"
                                size="icon"
                                className={cn(
                                    "size-8 rounded-full",
                                    status[system] === 'normal' && "bg-emerald-600 text-white hover:bg-emerald-700 dark:hover:bg-emerald-700 hover:text-white"
                                )}
                                aria-pressed={status[system] === 'normal'}
                                aria-label={`${system} normal`}
                                title="Normal"
                                onClick={() => toggleStatus(system, 'normal')}
                            >
                                <Check className="size-4" />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                className={cn(
                                    "size-8 rounded-full",
                                    status[system] === 'abnormal' && "bg-destructive text-destructive-foreground hover:bg-destructive/90 dark:hover:bg-destructive/90 hover:text-destructive-foreground"
                                )}
                                aria-pressed={status[system] === 'abnormal'}
                                aria-label={`${system} abnormal`}
                                title="Abnormal"
                                onClick={() => toggleStatus(system, 'abnormal')}
                            >
                                <X className="size-4" />
                            </Button>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    )
}
