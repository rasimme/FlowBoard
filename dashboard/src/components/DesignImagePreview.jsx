import { useDesignImage } from '../hooks/useDesignImage.js';

export const REPLACED = 'Replaced outside FlowBoard: this is not the image first seen under this name. A new state needs a new file name.';

// T-543-6: one image of a design topic in the file view. Whatever keeps it from
// being shown is said, instead of leaving the area empty.
export default function DesignImagePreview({ projectName, image, name }) {
  const { src, replaced, problem, onDamaged } = useDesignImage(projectName, image);

  if (problem) return <div className="file-preview-empty" role="status">{problem}</div>;
  if (!src) return <div className="file-preview-loading">Loading image...</div>;
  return (
    <>
      {replaced && (
        <div className="file-conflict-banner file-image-replaced" role="note">
          <span>{REPLACED}</span>
        </div>
      )}
      <img className="file-preview-image" src={src} alt={name} onError={onDamaged} />
    </>
  );
}
