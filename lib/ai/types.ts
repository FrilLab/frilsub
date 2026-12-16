export type ChromeAIAvailability =
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "available";

export interface ChromeDownloadProgressEvent {
  loaded: number;
  total?: number;
}

export interface ChromeCreateMonitor {
  addEventListener: (
    type: "downloadprogress",
    listener: (event: ChromeDownloadProgressEvent) => void,
  ) => void;
  removeEventListener?: (
    type: "downloadprogress",
    listener: (event: ChromeDownloadProgressEvent) => void,
  ) => void;
}

export interface ChromeLanguageDetectorOptions {
  expectedInputLanguages?: string[];
}

export interface ChromeLanguageDetectorCreateOptions
  extends ChromeLanguageDetectorOptions {
  signal?: AbortSignal;
  monitor?: (monitor: ChromeCreateMonitor) => void;
}

export interface ChromeLanguageDetectorResult {
  detectedLanguage?: string;
  confidence?: number;
}

export interface ChromeLanguageDetectorInstance {
  detect: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => Promise<ChromeLanguageDetectorResult[]>;
  destroy?: () => void;
  inputQuota?: number;
  measureInputUsage?: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => Promise<number>;
}

export interface ChromeLanguageDetectorAPI {
  availability: (
    options?: ChromeLanguageDetectorOptions,
  ) => Promise<ChromeAIAvailability>;
  create: (
    options?: ChromeLanguageDetectorCreateOptions,
  ) => Promise<ChromeLanguageDetectorInstance>;
}

export interface ChromeTranslatorOptions {
  sourceLanguage: string;
  targetLanguage: string;
}

export interface ChromeTranslatorCreateOptions extends ChromeTranslatorOptions {
  signal?: AbortSignal;
  monitor?: (monitor: ChromeCreateMonitor) => void;
}

export interface ChromeTranslatorInstance {
  translate: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => Promise<string>;
  destroy?: () => void;
  inputQuota?: number;
  measureInputUsage?: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => Promise<number>;
  sourceLanguage?: string;
  targetLanguage?: string;
}

export interface ChromeTranslatorAPI {
  availability: (
    options: ChromeTranslatorOptions,
  ) => Promise<ChromeAIAvailability>;
  create: (
    options: ChromeTranslatorCreateOptions,
  ) => Promise<ChromeTranslatorInstance>;
}

export interface ChromeLanguageModelExpectedIO {
  type: "text" | "audio" | "image";
  languages?: string[];
}

export interface ChromeLanguageModelAvailabilityOptions {
  expectedInputs?: ChromeLanguageModelExpectedIO[];
  expectedOutputs?: ChromeLanguageModelExpectedIO[];
}

// Read-only availability interface for the #70 exploratory audio-input note.
// Model creation and transcription are out of scope for #54.
export interface ChromeLanguageModelAPI {
  availability: (
    options?: ChromeLanguageModelAvailabilityOptions,
  ) => Promise<ChromeAIAvailability>;
}

export interface ChromeAIGlobalScope {
  Translator?: ChromeTranslatorAPI;
  LanguageDetector?: ChromeLanguageDetectorAPI;
  LanguageModel?: ChromeLanguageModelAPI;
  isSecureContext?: boolean;
  document?: unknown;
  ServiceWorkerGlobalScope?: unknown;
  navigator?: {
    onLine?: boolean;
    userAgent?: string;
    language?: string;
    userActivation?: {
      isActive?: boolean;
      hasBeenActive?: boolean;
    };
  };
}

export type CapabilityState =
  | "unsupported"
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "ready"
  | "failure";

export type RuntimeContextKind = "document" | "worker" | "unknown";

export type CapabilityErrorCode =
  | "api_unsupported"
  | "context_unsupported"
  | "invalid_language"
  | "same_language"
  | "model_unavailable"
  | "user_activation_required"
  | "aborted"
  | "download_failed"
  | "operation_failed";

export interface CapabilityStatus {
  state: CapabilityState;
  context: RuntimeContextKind;
  rawAvailability?: ChromeAIAvailability;
  progress?: number;
  errorCode?: CapabilityErrorCode;
  errorMessage?: string;
}

export interface LanguagePair {
  sourceLanguage: string;
  targetLanguage: string;
}

export const CORE_LANGUAGES = ["en", "ko", "ja"] as const;
export type CoreLanguage = (typeof CORE_LANGUAGES)[number];

export const CORE_TRANSLATION_PAIRS: readonly LanguagePair[] = [
  { sourceLanguage: "en", targetLanguage: "ko" },
  { sourceLanguage: "ko", targetLanguage: "en" },
  { sourceLanguage: "en", targetLanguage: "ja" },
  { sourceLanguage: "ja", targetLanguage: "en" },
  { sourceLanguage: "ko", targetLanguage: "ja" },
  { sourceLanguage: "ja", targetLanguage: "ko" },
];

export interface LanguagePairCapability {
  pair: LanguagePair;
  status: CapabilityStatus;
}

export interface AIEnvironmentSummary {
  context: RuntimeContextKind;
  isSecureContext: boolean;
  online: boolean | null;
  hasTranslator: boolean;
  hasLanguageDetector: boolean;
  hasLanguageModel: boolean;
  userActivationActive: boolean | null;
}

export interface DetectedLanguageCandidate {
  language: string;
  confidence: number;
}
