import { hashMediaUrl } from "./audio/detector";

const TIME_PARAMETERS = ["t", "start", "time_continue"];

/**
 * Identifies the page behind an address without keeping the address. A jump to
 * a time or to a part of the page is still the same page; `#/` and `#!` are how
 * some apps name their pages.
 */
export function videoPageKey(address: string | undefined): string | null {
  if (!address) return null;
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!/^#[/!]/.test(url.hash)) url.hash = "";
    for (const name of TIME_PARAMETERS) url.searchParams.delete(name);
    // Written the same way whether or not a parameter was taken out.
    url.search = url.searchParams.toString();
    return hashMediaUrl(url.href);
  } catch {
    return null;
  }
}
