import Settings from 'lucide-react/dist/esm/icons/settings.js'
import LogOut from 'lucide-react/dist/esm/icons/log-out.js'
import UserCircle from 'lucide-react/dist/esm/icons/circle-user.js'
import Search from 'lucide-react/dist/esm/icons/search.js'

import { OssalLogo } from '@/components/OssalLogo'
import { OfflineIndicator } from '@/components/OfflineIndicator'
import { Button } from '@/components/ui/button'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { useAuth } from '@/lib/auth'
import { ThemeToggle } from '../theme-toggle'
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useNavigate } from "react-router-dom"
import { useOmniSearch } from '@/shared/components/omni-search/OmniSearchContext'

import NotificationCenter from "./NotificationCenter"
import { ChronicleNavigation } from './sidebar'
import { cn } from '@/lib/utils'

export function OmniBar({ clinical = false }) {
    const { user, logout } = useAuth()
    const navigate = useNavigate()
    const { openDialog } = useOmniSearch()

    const handleLogout = async () => {
        await logout()
    }

    return (
        <header className={cn("fixed inset-x-0 top-0 z-50 flex w-full items-center border-b border-border/70 px-2 lg:gap-3 lg:px-5", clinical
            ? "h-14 gap-1 bg-[#153e35] text-white dark:bg-[#102f28] [&_button]:text-white [&_button:hover]:bg-white/15 [&_button:focus-visible]:ring-white [&_button_svg]:text-white"
            : "h-16 gap-2 bg-background/95 backdrop-blur-sm")}>
            <SidebarTrigger aria-keyshortcuts="Meta+B Control+B" title="Toggle navigation" className={cn("rounded-[10px] hover:bg-accent hover:text-foreground", !clinical && 'text-muted-foreground')} />
            {clinical ? <ChronicleNavigation /> : (
                <OssalLogo className="mr-2 hidden h-8 w-auto shrink-0 sm:block" />
            )}
            <svg role="img" aria-label="Ossal" width="32" height="32" viewBox="-102.4 0 1024 1024"
                className={cn("shrink-0 ossal-logo", clinical ? "ossal-reverse md:hidden" : "sm:hidden")}>
                <use href="#ossal-mark" />
            </svg>

            <div className="@container flex min-w-16 max-w-xl flex-1 items-center justify-center gap-1 lg:gap-2">
                <Button
                    variant="outline"
                    className={cn("h-10 min-w-9 flex-1 justify-start gap-2.5 @max-[8rem]:justify-center @max-[8rem]:gap-0 @max-[8rem]:px-1 rounded-[10px] border-input/80 bg-card px-3 text-sm font-normal shadow-[var(--shadow-control)] hover:bg-accent/70", clinical && "h-9 border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white [&_span]:text-white/90")}
                    onClick={openDialog}
                    aria-label="Search patients, pages, or actions"
                    aria-keyshortcuts="Meta+K Control+K"
                >
                    <Search data-icon="inline-start" aria-hidden="true" className="text-muted-foreground" />
                    <span className="hidden min-w-0 truncate text-muted-foreground @md:block">Search patients, pages, or actions…</span>
                    <span className="min-w-0 truncate text-muted-foreground @max-[8rem]:hidden @md:hidden">Search…</span>
                    <kbd aria-hidden="true" className={cn("pointer-events-none ml-auto hidden h-5 select-none items-center gap-1 rounded-md border border-border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground @sm:flex", clinical && "border-white/20 bg-transparent text-white")}>
                        <span className="text-xs">⌘</span>K
                    </kbd>
                </Button>
                <OfflineIndicator />
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1 lg:gap-2">
                {/* Unified notification center */}
                <NotificationCenter />


                <ThemeToggle />

                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label="Account menu">
                            <UserCircle aria-hidden="true" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-56" align="end" forceMount>
                        <DropdownMenuLabel className="font-normal">
                            <div className="flex flex-col gap-y-1">
                                <p className="text-sm font-medium leading-snug">
                                    {user?.firstName && user?.lastName
                                        ? `${user.firstName} ${user.lastName}`
                                        : user?.firstName || user?.lastName || "User"}
                                </p>
                                <p className="text-xs capitalize leading-snug text-muted-foreground">
                                    {user?.role?.replaceAll('_', ' ') || ""}
                                </p>
                            </div>
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                            <DropdownMenuItem onClick={() => navigate('/settings')}>
                                <Settings aria-hidden="true" />
                                <span>Settings</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={handleLogout}>
                                <LogOut aria-hidden="true" />
                                <span>Log out</span>
                            </DropdownMenuItem>
                        </DropdownMenuGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </header>
    )
}
