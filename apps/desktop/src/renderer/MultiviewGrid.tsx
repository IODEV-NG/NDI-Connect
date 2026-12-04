import type { TileModel } from "./cameraModel";
import { gridColumns } from "./cameraModel";
import { CameraTile, type PairHint } from "./CameraTile";

interface MultiviewGridProps {
  tiles: readonly TileModel[];
  streams: Readonly<Record<string, MediaStream>>;
  selectedId: string | null;
  hint: PairHint;
  /** Filmstrip mode: one row of compact tiles under the large preview. */
  compact?: boolean;
  onSelect: (peerId: string) => void;
}

export function MultiviewGrid({
  tiles,
  streams,
  selectedId,
  hint,
  compact = false,
  onSelect,
}: MultiviewGridProps) {
  const columns = compact ? tiles.length : gridColumns(tiles.length);
  return (
    <div
      className={`grid${compact ? " grid--strip" : ""}`}
      style={{ ["--cols" as string]: String(columns) }}
      role="list"
      aria-label="Camera multiview"
    >
      {tiles.map((tile) => (
        <div role="listitem" className="grid-cell" key={tile.index}>
          <CameraTile
            tile={tile}
            stream={tile.peerId ? (streams[tile.peerId] ?? null) : null}
            selected={tile.peerId !== null && tile.peerId === selectedId}
            compact={compact}
            hint={hint}
            onSelect={onSelect}
          />
        </div>
      ))}
    </div>
  );
}
