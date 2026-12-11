import { Button } from "@/components/ui/button";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { isRustV2ApiMode } from "@/lib/api/v2/runtime";

// Get role-specific home page
const getRoleHomePage = (role) => {
  if (['nurse', 'head_nurse', 'nurse_practitioner'].includes(role)) {
    return '/patients';
  }
  if (['doctor', 'inpatient_doctor', 'practitioner', 'physician'].includes(role)) {
    return isRustV2ApiMode() ? '/my-work' : '/dashboards/inpatient';
  }
  if (['receptionist', 'front_desk'].includes(role)) {
    return '/dashboards/reception';
  }
  if (role === 'admin') {
    return '/dashboards/admin';
  }
  // Support staff go to their workflow pages
  if (['pharmacist', 'pharmacy_tech'].includes(role)) {
    return '/pharmacy/dispensing';
  }
  if (role === 'lab_technician') {
    return '/laboratory/dashboard';
  }
  if (role === 'billing') {
    return '/billing';
  }
  return '/';
};

export default function UnauthorizedPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const homePage = getRoleHomePage(user?.role);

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
          <Button variant="outline" onClick={() => navigate(homePage)}>Go to Dashboard</Button>
        </div>
      </div>
    </div>
  );
}
