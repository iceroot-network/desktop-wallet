import { useState } from "react";
import { ArrowRight, Copy, LayoutGrid, List, Search, Settings2, Trash2, Users } from "lucide-react";
import { readSetting, writeSetting } from "./deviceSettings";
import { EditableIcon, type SaveIcon } from "./WalletIcon";
import { localDisplayNames, type Contact } from "./storage";
import "./contacts.css";

type Layout = "grid" | "list";

function savedLayout(): Layout {
  try { return readSetting("contactLayout") === "list" ? "list" : "grid"; }
  catch { return "grid"; }
}

type ContactsProps = {
  contacts: Contact[];
  theme: string;
  onSaveIcon: SaveIcon;
  privateMode: boolean;
  onAdd: () => void;
  onEdit: (contact: Contact) => void;
  onDelete: (contact: Contact) => void;
  onCopy: (value: string, label?: string) => void;
};

export function Contacts({ contacts, theme, onSaveIcon, privateMode, onAdd, onEdit, onDelete, onCopy }: ContactsProps) {
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useState(savedLayout);
  const labels = localDisplayNames(contacts, "Contact");
  const search = query.trim().toLowerCase();
  const matches = contacts.filter(contact => {
    const fields = privateMode ? [contact.name, contact.note] : [contact.name, contact.address, contact.note];
    return fields.join(" ").toLowerCase().includes(search);
  });

  function chooseLayout(next: Layout) {
    setLayout(next);
    try { writeSetting("contactLayout", next); }
    catch { /* Keep this view usable even when device storage is unavailable. */ }
  }

  return <section className="contact-index">
    <div className="contact-index-head">
      <div>
        <h2>Address book <span className="count-badge">{contacts.length}</span></h2>
        <span className="contact-local">Saved on this device</span>
      </div>
      {contacts.length > 0 && <div className="contact-tools">
        <label className="search-field contact-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search contacts" aria-label="Search contacts" />
        </label>
        <div className="contact-layout" role="group" aria-label="Contacts layout">
          <button type="button" className="icon-button" aria-label="Grid view" title="Grid view" aria-pressed={layout === "grid"} onClick={() => chooseLayout("grid")}><LayoutGrid size={17} /></button>
          <button type="button" className="icon-button" aria-label="List view" title="List view" aria-pressed={layout === "list"} onClick={() => chooseLayout("list")}><List size={18} /></button>
        </div>
      </div>}
    </div>
    {matches.length ? <div className={layout === "grid" ? "contact-card-grid" : "contact-list"}>
      {matches.map(contact => {
        const label = labels.get(contact.id) ?? contact.name;
        return <article className="contact-card" key={contact.id}>
          <EditableIcon contact name={label} value={contact.icon} theme={theme}
            onSave={value => onSaveIcon(contact.id, value)} />
          <div className="contact-card-main">
            <strong>{label}</strong>
            <code title={privateMode ? "Hidden in privacy mode" : undefined}>{privateMode ? "••••••••••••" : contact.address}</code>
            {contact.note && <small>{contact.note}</small>}
          </div>
          <div className="contact-card-actions">
            <button className="icon-button" onClick={() => onCopy(contact.address, "Address reference copied")} title="Copy reference" aria-label={`Copy ${label} address reference`}><Copy size={15} /></button>
            <button className="icon-button" onClick={() => onEdit(contact)} title="Edit contact" aria-label={`Edit ${label}`}><Settings2 size={15} /></button>
            <button className="icon-button" onClick={() => onDelete(contact)} title="Remove contact" aria-label={`Remove ${label}`}><Trash2 size={15} /></button>
          </div>
        </article>;
      })}
    </div> : <div className="contact-empty-card">
      <span className="contact-empty-mark"><Users size={23} /></span>
      <div>
        <strong>{query ? "No matching contacts" : "Create a contact"}</strong>
        <p>{query ? "Try another name or address reference." : "Save names and address references for future transfers."}</p>
        {!query && <button className="text-link" onClick={onAdd}>Add your first contact <ArrowRight size={14} /></button>}
      </div>
    </div>}
  </section>;
}
