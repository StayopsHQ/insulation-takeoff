const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
}[c]));
const attributes = values => Object.entries(values || {})
  .filter(([,value]) => value !== false && value != null)
  .map(([key,value]) => value === true ? ` ${key}` : ` ${key}="${escape(value)}"`)
  .join("");

/**
 * Use native radios styled as buttons for up to four actual choices; preserve a
 * native select for empty or larger dynamic lists. An instructional placeholder
 * is not counted as an option, and is never auto-selected as a real choice.
 */
export function renderChoiceField({
  id,label,options=[],selected="",placeholder="Choose an option…",disabled=false,
  required=false,data={}
}={}) {
  const choices=(options||[]).map(option=>({
    value:String(option.value),label:String(option.label ?? option.value)
  }));
  const selectedValue=selected == null ? "" : String(selected);
  const commonData=attributes(data);
  const disabledAttr=disabled?" disabled":"";
  const requiredAttr=required?" required":"";
  if(choices.length>0 && choices.length<=4) {
    return `<fieldset id="${escape(id)}" class="choice-field"${disabled?" disabled":""}${required?' aria-required="true"':""}>
      <legend>${escape(label)}</legend>
      <div class="choice-options">${choices.map((choice,index)=>{
        const value=escape(choice.value);
        const checked=selectedValue===choice.value;
        const inputId=`${id}-option-${index}`;
        return `<label class="choice-option" for="${escape(inputId)}">
          <input class="choice-radio" id="${escape(inputId)}" type="radio" name="${escape(id)}" value="${value}"${checked?" checked":""}${disabledAttr}${requiredAttr} data-choice-name="${escape(id)}"${commonData}>
          <span class="choice-chip"><span class="choice-chip-label">${escape(choice.label)}</span><span class="choice-check" aria-hidden="true">${checked?"✓":""}</span></span>
        </label>`;
      }).join("")}</div>
      ${placeholder&& !choices.some(choice=>choice.value===selectedValue)?`<p class="choice-prompt">${escape(placeholder)}</p>`:""}
    </fieldset>`;
  }
  return `<label class="select-choice-field">${escape(label)}
    <select id="${escape(id)}" name="${escape(id)}"${disabledAttr}${requiredAttr} data-choice-name="${escape(id)}"${commonData}>
      ${placeholder?`<option value="">${escape(placeholder)}</option>`:""}
      ${choices.map(choice=>`<option value="${escape(choice.value)}"${selectedValue===choice.value?" selected":""}>${escape(choice.label)}</option>`).join("")}
    </select>
  </label>`;
}

export function readChoiceValue(selector,doc=globalThis.document) {
  const root=typeof selector==="string"?doc?.querySelector(selector):selector;
  if(!root)return "";
  if(root.tagName==="SELECT")return root.value||"";
  const selected=root.querySelector?.('input[type="radio"]:checked');
  if(selected)return selected.value||"";
  const select=root.querySelector?.("select");
  if(select)return select.value||"";
  return root.value||"";
}
