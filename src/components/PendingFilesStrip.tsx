import React, { useEffect, useMemo } from 'react';
import { FileText, X } from 'lucide-react';
import { isImageFile } from '../utils/clipboardImages';

interface PendingFilesStripProps {
  files: File[];
  onRemove: (idx: number) => void;
}

export const PendingFilesStrip: React.FC<PendingFilesStripProps> = ({ files, onRemove }) => {
  const previews = useMemo(
    () =>
      files.map((file) => ({
        file,
        url: isImageFile(file) ? URL.createObjectURL(file) : null,
      })),
    [files]
  );

  useEffect(() => {
    return () => {
      for (const p of previews) {
        if (p.url) URL.revokeObjectURL(p.url);
      }
    };
  }, [previews]);

  if (files.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5 px-2 pb-2">
      {previews.map(({ file, url }, idx) => (
        <div
          key={`${file.name}-${idx}`}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.06] px-2 py-1 text-xs text-zinc-200"
        >
          {url ? (
            <img
              src={url}
              alt={file.name}
              className="w-6 h-6 rounded object-cover border border-white/20 shrink-0"
            />
          ) : (
            <FileText className="w-3.5 h-3.5 text-teal-300 shrink-0" />
          )}
          <span className="max-w-[160px] truncate">{file.name}</span>
          <button
            type="button"
            onClick={() => onRemove(idx)}
            className="text-zinc-400 hover:text-white shrink-0"
            aria-label={`Remove ${file.name}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
