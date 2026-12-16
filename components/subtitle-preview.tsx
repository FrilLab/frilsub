import { Copy } from "lucide-react";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";

export function SubtitlePreview({
  text,
  loading,
  disabled,
  readOnly = false,
  maxLength,
  onChange,
  onCopy,
}: {
  text: string;
  loading: boolean;
  disabled: boolean;
  readOnly?: boolean;
  maxLength: number;
  onChange: (text: string) => void;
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
            placeholder={chrome.i18n.getMessage("editorPlaceholder")}
            disabled={disabled}
            readOnly={readOnly}
            maxLength={maxLength}
            value={text}
            onChange={(event) => onChange(event.target.value)}
            className="preview-textarea"
          />
          <Button
            variant="ghost"
            size="icon"
            className="copy-button"
            aria-label={chrome.i18n.getMessage("copy")}
            title={chrome.i18n.getMessage("copy")}
            disabled={disabled || !text}
            onClick={onCopy}
          >
            <Copy size={15} />
          </Button>
        </>
      )}
    </div>
  );
}
