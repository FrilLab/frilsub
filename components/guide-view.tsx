import { Captions, Languages, PencilLine, ToggleRight } from "lucide-react";
import { uiMessage } from "../lib/ui-locale";
import { Button } from "./ui/button";

const STEPS = [
  { icon: ToggleRight, title: "guideDetectTitle", text: "guideDetectText" },
  { icon: Captions, title: "guideStartTitle", text: "guideStartText" },
  { icon: Languages, title: "guideTranslateTitle", text: "guideTranslateText" },
  { icon: PencilLine, title: "guideTextTitle", text: "guideTextText" },
] as const;

/** How to use FrilSub on one screen, opened from Settings. */
export function GuideView({ onClose }: { onClose: () => void }) {
  return (
    <section className="guide-view" aria-label={uiMessage("guideTitle")}>
      <div className="settings-header">
        <h2 className="settings-title">{uiMessage("guideTitle")}</h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-muted hover:text-foreground"
          onClick={onClose}
        >
          {uiMessage("settingsBack")}
        </Button>
      </div>
      <ol className="guide-steps">
        {STEPS.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <Icon size={18} aria-hidden="true" />
            <div>
              <h3>{uiMessage(title)}</h3>
              <p className="m-0">{uiMessage(text)}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
