import { basemapCredits, type BasemapSource } from "../basemaps";
import { openLink } from "../host";
import { useText } from "../text";

export function Attribution({ source, hint }: { source: BasemapSource; hint: string | null }) {
  const text = useText();
  const credits = basemapCredits(source);
  if (!credits.length && !hint) return null;
  return <div className="spatial-attribution" data-map-inset="bottom" role="group" aria-label={text("basemap.credits", "배경지도 출처")}>
    {hint ? <p className="spatial-attribution-hint">{hint}</p> : null}
    {credits.map((parts, line) => <p key={line}>{parts.map((part, index) => part.url
      ? <button key={index} type="button" className="spatial-link" onClick={() => openLink(part.url!)}>{part.text}</button>
      : <span key={index}>{part.text}</span>)}</p>)}
  </div>;
}
