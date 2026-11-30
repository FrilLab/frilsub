import { Copy } from "lucide-react";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";

export function SubtitlePreview({
  text,
  loading,
  onCopy,
}: {
  text: string;
  loading: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="preview-wrap">
      {loading ? (
        <div className="preview-loading" role="status">
          <Spinner />
          <span>{chrome.i18n.getMessage("loading")}</span>
        </div>
      ) : (
        <>
          <Textarea
            aria-label={chrome.i18n.getMessage("previewLabel")}
            readOnly
            value={text}
            className="preview-textarea"
          />
          <Button
            variant="ghost"
            size="icon"
            className="copy-button"
            aria-label={chrome.i18n.getMessage("copy")}
            title={chrome.i18n.getMessage("copy")}
            disabled={!text}
            onClick={onCopy}
          >
            <Copy size={15} />
          </Button>
        </>
      )}
    </div>
  );
}
