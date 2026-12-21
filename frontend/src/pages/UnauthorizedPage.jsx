import { Button } from "@/components/ui/button";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { useWorkspaceHome } from "@/shared/hooks/useWorkspaceHome";

export default function UnauthorizedPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { home, pending } = useWorkspaceHome(user);

  return (
    <div className="hms-workspace-shell flex flex-col items-center justify-center min-h-svh p-4 text-center">
      <div className="hms-workspace-sheet space-y-6 max-w-md w-full p-8 sm:p-10">
        <div className="space-y-2">
          <h1 className="font-display text-3xl sm:text-4xl text-foreground">Access Denied</h1>
          <p className="text-sm sm:text-base text-muted-foreground">
            You don't have permission to access this page.
          </p>
        </div>
        <div className="space-y-2 rounded-[12px] bg-muted/60 px-4 py-3 text-sm text-muted-foreground">
          <p>
            Your current role: <span className="font-medium text-foreground">{user?.role || "Unknown"}</span>
          </p>
          <p>
            Please contact an administrator if you believe this is an error.
          </p>
        </div>
        <div className="flex flex-col gap-2 min-[400px]:flex-row justify-center">
          <Button onClick={() => navigate(-1)}>Go Back</Button>
          <Button variant="outline" disabled={pending} onClick={() => navigate(home || '/settings', { replace: true })}>
            {pending || home ? 'Go to Dashboard' : 'Go to Settings'}
          </Button>
        </div>
      </div>
    </div>
  );
}
