import React from 'react';
import { base44 } from '@/api/base44Client';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Loader2, Trash2, Upload } from 'lucide-react';

// The video of one stop in a GUIDE tour (Enda, 2026-12-20). Only the app's own help guide
// ("Exploring Explore Crete") is a guide tour: each stop is one short how-to video instead
// of narration. Admin-only — the field is not on the narrator write list, so the server
// never takes it from a narrator either. Each language version holds its own video.
//
// Base44 accepts an MP4 of up to 50 MB through UploadFile; anything bigger is refused here
// first, with a plain message, instead of failing half-way through an upload.
export const MAX_VIDEO_MB = 50;

export default function WaypointVideoField({ value, onChange, disabled = false }) {
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState('');
  const inputRef = React.useRef(null);

  const handleFile = async (file) => {
    setError('');
    if (!file) return;
    const isMp4 = file.type === 'video/mp4' || /\.mp4$/i.test(file.name || '');
    if (!isMp4) {
      setError('Please choose an MP4 video.');
      return;
    }
    if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
      setError(`This video is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_VIDEO_MB} MB.`);
      return;
    }
    setUploading(true);
    try {
      const { file_url } = await base44.integrations.Core.UploadFile({ file });
      onChange(file_url || '');
    } catch (err) {
      setError('The upload failed. Please try again.');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-2">
      <Label className="text-slate-400 text-xs block">Video (guide tour)</Label>
      {value ? (
        <video
          src={value}
          controls
          playsInline
          preload="metadata"
          className="w-full max-w-xs rounded-lg border border-slate-600 bg-black"
        />
      ) : (
        <p className="text-xs text-slate-500">No video at this stop yet.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="video/mp4,.mp4"
          className="hidden"
          onChange={(e) => handleFile(e.target.files && e.target.files[0])}
        />
        <Button
          type="button"
          size="sm"
          disabled={disabled || uploading}
          onClick={() => inputRef.current && inputRef.current.click()}
          className="bg-purple-600 hover:bg-purple-700 text-white gap-2"
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          {value ? 'Replace video' : 'Upload video'}
        </Button>
        {value && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || uploading}
            onClick={() => onChange('')}
            className="gap-2 border-slate-500 text-slate-200 bg-slate-700 hover:bg-slate-600"
          >
            <Trash2 className="w-4 h-4" /> Remove video
          </Button>
        )}
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <p className="text-xs text-slate-500">MP4, up to {MAX_VIDEO_MB} MB. Played over the internet; never part of an offline download.</p>
    </div>
  );
}
