let pending;

export function openCrmDraft(draft) {
  pending = draft;
  window.rpmNavigate("/?tab=clients&practice=government-draft");
}

export function takeCrmDraft() {
  const draft = pending;
  pending = undefined;
  return draft;
}
