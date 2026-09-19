import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { SettingsModal } from "@/components/SettingsModal";

export const Route = createFileRoute("/settings")({
  component: SettingsPageRoute,
});

function SettingsPageRoute() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate({ to: "/", search: { settings: true }, replace: true });
  }, [navigate]);

  return (
    <div className="min-h-screen text-foreground relative">
      <SettingsModal
        open={true}
        onClose={() => navigate({ to: "/" })}
        onStartTour={() => navigate({ to: "/", search: { tour: true } })}
      />
    </div>
  );
}

export { SettingsModal };
