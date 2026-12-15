/** The Schedule Me Now mark. Decorative: the text next to it carries the name. */
export function BrandMark({ size = 32 }: { size?: number }) {
  return <img className="brand-mark" src="/brand/mark.png" alt="" width={size} height={size} />;
}

/** Mark + "Schedule Me Now" wordmark, with "Now" in the brand accent colour. */
export function BrandLockup({ size = 32 }: { size?: number }) {
  return (
    <span className="brand-lockup">
      <BrandMark size={size} />
      <span className="brand-name">
        Schedule Me <span className="brand-now">Now</span>
      </span>
    </span>
  );
}
