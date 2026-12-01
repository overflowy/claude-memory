import { Icon } from "./Icon";

/** Says the file changed on disk while it has edits, and offers the disk version when there is one. */
export function DiskBanner({ message, onLoad, onKeep }: { message: string; onLoad?: () => void; onKeep: () => void }) {
  return (
    <div className="banner banner-warn" role="alert">
      <Icon name="warn" size={14} />
      <span>{message}</span>
      {onLoad && (
        <button className="btn btn-small" onClick={onLoad}>
          Load Disk Version
        </button>
      )}
      <button className="btn btn-small" onClick={onKeep}>
        Keep Mine
      </button>
    </div>
  );
}
