import React, { useRef, useState } from 'react';
import { Upload, X, FileSpreadsheet } from 'lucide-react';
import { ACCEPTED_EXTENSIONS, api } from '../api';
import { CATEGORY_LABELS } from '../sourceCategory';
import type { SourceCategory } from '../types';

interface FileUploaderProps {
  onUploaded: (result: { ids: string[]; messages: string[]; errors: string[] }) => void;
  compact?: boolean;
  targetCategory?: SourceCategory | 'auto';
}

export const FileUploader: React.FC<FileUploaderProps> = ({
  onUploaded,
  compact = false,
  targetCategory = 'auto',
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const handleSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files || []);
    if (list.length) setSelected(list);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected.length || uploading) return;
    setUploading(true);
    setProgress({ done: 0, total: selected.length });
    try {
      const res = await api.uploadFiles(
        selected,
        (done, total) => setProgress({ done, total }),
        targetCategory
      );
      setSelected([]);
      if (inputRef.current) inputRef.current.value = '';
      onUploaded(res);
    } catch (err) {
      onUploaded({
        ids: [],
        messages: [],
        errors: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setUploading(false);
      setProgress(null);
    }
  };

  const categoryText = targetCategory === 'auto' ? 'Auto-detect category' : CATEGORY_LABELS[targetCategory];

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div
        onClick={() => inputRef.current?.click()}
        className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.16] bg-white/[0.03] hover:bg-white/[0.06] hover:border-teal-400/45 transition-colors cursor-pointer text-center ${
          compact ? 'px-4 py-4' : 'px-6 py-7'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED_EXTENSIONS}
          onChange={handleSelect}
          className="hidden"
        />
        <Upload className="w-5 h-5 text-teal-300 mb-1.5" />
        <p className="text-sm font-medium text-zinc-100">
          {targetCategory === 'auto'
            ? 'Choose files to store and index'
            : `Choose ${CATEGORY_LABELS[targetCategory]} files to add and index`}
        </p>
        <p className="text-xs text-zinc-400 mt-0.5">
          Excel, CSV, PDF, Word, TXT, MD, JSON, or images (PNG, JPG, WebP)
        </p>
      </div>

      {selected.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {selected.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-black/30 px-2.5 py-1.5 text-xs text-zinc-200"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-teal-300 shrink-0" />
                <span className="max-w-[180px] truncate">{file.name}</span>
                <button
                  type="button"
                  onClick={() => setSelected((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-zinc-400 hover:text-white p-0.5"
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="submit"
            disabled={uploading}
            className="inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50 transition-colors min-h-[40px]"
          >
            {uploading
              ? progress
                ? `Storing files (${progress.done}/${progress.total})…`
                : 'Reading and storing files…'
              : `Add ${selected.length} file${selected.length > 1 ? 's' : ''}${targetCategory === 'auto' ? '' : ` to ${categoryText}`}`}
          </button>
        </div>
      )}
    </form>
  );
};
