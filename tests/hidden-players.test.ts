import { describe, expect, it } from "vitest";
import { withHiddenPlayers } from "../lib/video/hidden-players";
import type { VideoPlayer } from "../lib/video/players";

const player = (id: string, rest: Partial<VideoPlayer> = {}): VideoPlayer => ({
  id,
  duration: 300,
  width: 900,
  height: 506,
  paused: false,
  visible: true,
  frameId: 0,
  ...rest,
});
const known = { documentId: "doc", players: [player("doc:1")] };
const away = (players: VideoPlayer[], documentId = "doc") => ({
  documentId,
  focused: false,
  players,
});
const ids = (result: { players: readonly VideoPlayer[] }) =>
  result.players.map(({ id }) => id);

describe("players that a page hides while the popup is open", () => {
  it("keeps a player that was taken out of the page", () => {
    const result = withHiddenPlayers(known, away([]));
    expect(result.hidden).toBe(true);
    expect(result.players).toEqual([player("doc:1", { paused: true })]);
  });

  it("keeps what is known of a player that was emptied", () => {
    const result = withHiddenPlayers(
      known,
      away([player("doc:1", { duration: null })]),
    );
    expect(result.players).toEqual([player("doc:1", { paused: true })]);
  });

  it("believes the page while it is in focus", () => {
    const result = withHiddenPlayers(known, { ...away([]), focused: true });
    expect(result).toEqual({ players: [], hidden: false });
  });

  it("forgets the players of another document", () => {
    expect(ids(withHiddenPlayers(known, away([], "next")))).toEqual([]);
  });

  it("lets a new video in the same frame take over", () => {
    const next = withHiddenPlayers(known, away([player("doc:2")]));
    expect(ids(next)).toEqual(["doc:2"]);
    const advert = player("ad:1", { frameId: 5 });
    expect(ids(withHiddenPlayers(known, away([advert])))).toEqual([
      "doc:1",
      "ad:1",
    ]);
  });

  it("does not remember a player that never had a video", () => {
    const empty = {
      documentId: "doc",
      players: [player("doc:1", { duration: null })],
    };
    expect(withHiddenPlayers(empty, away([])).hidden).toBe(false);
  });
});
