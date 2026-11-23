import { INPUT_FIELDS } from "./interpretationContract.js";
import { normalizeNumbers } from "./parser.js";
import { findVoiceSectionMentions } from "./voiceBoundaries.js";

const WALLS = ["exterior walls","basement exterior","party walls","garage walls"];
const NUMBER = "(?:\\d+(?:\\.\\d+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)";
const empty = () => Object.fromEntries(Object.keys(INPUT_FIELDS.properties).map(k=>[k,k==="lengths"?[]:null]));
const nextGroup = () => new RegExp(`\\b(?:now|back\\s+to|then|next)\\s+${NUMBER}\\s*(?:inch(?:es)?\\s*)?(?:on\\s+centers?|oc)\\b`, "ig");
export const wallSpacingAnnouncements = text => [...text.matchAll(nextGroup())];
const correction = () => new RegExp(`\\b(?:actually\\s+)?(?:make\\s+that|correction[,\\s]*(?:make\\s+that)?|actually)\\s*[,\\s]*(${NUMBER})\\s+bays?\\b(?:[,\\s]*not\\s+${NUMBER}(?:\\s+bays?)?)?[.!]?`, "ig");

function wallInputs(source, context) {
  const text = normalizeNumbers(source);
  const fields = empty();
  const patterns = {
    bays:/\b(\d+(?:\.\d+)?)\s*bays?\b/g,
    framing:/\b(2\s*x\s*[46])\b/g,
    spacing:/\b(\d+(?:\.\d+)?)\s*(?:ft\s*)?oc\b/g,
    height:/\b(\d+(?:\.\d+)?)\s*ft\b(?!\s*oc)/g
  };
  for (const [key, pattern] of Object.entries(patterns)) {
    const matches = [...text.matchAll(pattern)];
    if (matches.length > 1) return null;
    fields[key] = matches.length ? key==="framing" ? matches[0][1].replace(/\s/g,"") : Number(matches[0][1]) :
      key==="bays" ? null : context?.[key] ?? null;
  }
  fields.material = text.match(/\br\s*[- ]?\s*(11|13|15|19|20|21|30|38|49)\b/i)?.[0].toUpperCase().replace(/\s/g,"") ?? null;
  return fields.bays == null ? null : fields;
}

// Recover an explicitly segmented wall flow even if the interpreter collapsed
// it into one "conflicting details" record. Extract inputs only, never quantities.
export function splitWallFlowEvents(data) {
  const ids = new Set(data.events.map(e=>e.id));
  const uniqueId = base => {
    let id=base.slice(0,65), suffix=0;
    while(ids.has(id)) id=`${base.slice(0,60)}-${++suffix}`;
    ids.add(id); return id;
  };
  return {...data,events:data.events.flatMap(event=>{
    if (!WALLS.includes(event.section) ||
        findVoiceSectionMentions(event.sourceText).some(m=>m.section && m.section!==event.section)) return [event];
    const starts = [...event.sourceText.matchAll(nextGroup())].map(m=>m.index).filter(i=>i>0);
    if (!starts.length && !correction().test(event.sourceText)) return [event];
    const bounds=[0,...starts,event.sourceText.length], result=[];
    let context=null;
    for(let i=0;i<bounds.length-1;i++) {
      const source=event.sourceText.slice(bounds[i],bounds[i+1]);
      const corrections=[...source.matchAll(correction())];
      const first=corrections[0]?.index ?? source.length;
      const original=source.slice(0,first).trim();
      const fields=wallInputs(original,context);
      // Do not promote unsupported interpretations or manufacture a first
      // group's missing inputs from the following group.
      if (!fields || !original || !i && (!fields.framing || fields.spacing==null || fields.height==null)) return [event];
      const id=i ? uniqueId(`${event.id}-wall-${i}`) : event.id;
      result.push({...event,id,kind:"measurement",sourceText:original,targetId:null,fields,clarification:null});
      context=fields;
      for(let c=0;c<corrections.length;c++) {
        const match=corrections[c], end=corrections[c+1]?.index ?? source.length;
        const spoken=source.slice(match.index,end).trim();
        // Only an explicit bay correction and a duplicate-count explanation
        // belong here. Other measurement speech must not be swallowed.
        const tail=source.slice(match.index+match[0].length,end).trim();
        if (tail && !new RegExp(`^I\\s+counted\\s+${NUMBER}\\s+twice[.!]?\\s*$`,"i").test(tail)) return [event];
        const bays=Number(normalizeNumbers(match[1]));
        result.push({...event,id:uniqueId(`${event.id}-bay-correction-${i}-${c}`),
          kind:"correction",sourceText:spoken,targetId:id,
          fields:{...empty(),bays},clarification:null});
      }
    }
    return result.length>1 ? result : [event];
  })};
}
