import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";

export function SubtitlePreview({
  text,
  loading,
  disabled = false,
  readOnly = false,
  maxLength,
  placeholder,
  onChange,
}: {
  text: string;
  loading: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  maxLength: number;
  placeholder?: string;
  onChange: (text: string) => void;
}) {
  return (
    <div className="preview-wrap">
      {loading ? (
        <div className="preview-loading" role="status">
          <Spinner />
          <span>{chrome.i18n.getMessage("loading")}</span>
        </div>
      ) : (
        <Textarea
          aria-label={chrome.i18n.getMessage("previewLabel")}
          placeholder={placeholder ?? ""}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={maxLength}
          value={text}
          onChange={(event) => onChange(event.target.value)}
          className="preview-textarea"
        />
      )}
    </div>
  );
}
