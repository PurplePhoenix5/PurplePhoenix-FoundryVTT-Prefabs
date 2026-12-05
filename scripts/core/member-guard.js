/**
 * Pure guard helpers deciding when manual edits or deletions of an individual
 * embedded document belonging to a linked Prefab instance should be blocked.
 *
 * Rules:
 * - Tiles, Lights, Sounds, Regions: protected on their native layers until the Prefab is unlinked.
 * - Walls: endpoint geometry (`c`) is protected while door state (`ds`) & flags remain editable.
 * - Tokens: unlocking/relocking via TokenHUD (`locked`) is ALWAYS permitted — even while the
 *   parent Prefab instance itself is linked or locked. Once a Token is unlocked (`!doc.locked`)
 *   (or within the same update that unlocks it), it can be freely moved, rotated, resized, or
 *   deleted on the Token layer without unlinking the Prefab.
 */

export const PROTECTED_FIELDS_BY_DOC = Object.freeze({
  Tile: ["x", "y", "width", "height", "rotation", "locked"],
  Wall: ["c"], // Door state (ds) & flags remain editable so doors can still be opened/closed
  AmbientLight: ["x", "y", "rotation", "locked"],
  AmbientSound: ["x", "y", "locked"],
  Token: ["x", "y", "width", "height", "rotation"], // `locked` stays toggleable on linked Tokens
  Region: ["shapes", "locked"]
});

function hasOwn(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
}

/**
 * Check whether an embedded document mutation originates from our own internal engine,
 * Foundry core undo history, or Monk's Active Tile Triggers (MATT) runtime automation.
 */
export function isTrustedAutomationOrUndo(options = {}) {
  if (!options || typeof options !== "object") return false;
  return Boolean(
    options.ppPrefabsInternal
    || options.isUndo
    || options.tileTeleport
    || options.originaltile
    || typeof options.bypass === "boolean"
  );
}

/**
 * Determine whether a manual `preUpdate<DocumentName>` call on an actively linked Prefab member
 * should be blocked.
 *
 * @param {string} documentName - Foundry embedded document name ("Tile", "Wall", "Token", ...)
 * @param {object} doc - Embedded document being updated
 * @param {object} changes - Incoming diff object
 * @param {object} [options] - Foundry database update options
 * @returns {boolean} true if the update should be blocked
 */
export function shouldBlockLinkedMemberUpdate(documentName, doc, changes, options = {}) {
  if (isTrustedAutomationOrUndo(options)) return false;

  if (documentName === "Token") {
    const isCurrentlyLocked = Boolean(doc?.locked);
    const willBeUnlocked = hasOwn(changes, "locked") ? changes.locked === false : !isCurrentlyLocked;
    // Allow unlocking at all times, and allow all edits while the Token is unlocked
    if (willBeUnlocked) return false;
    // Allow re-locking an unlocked Token (unless the update also mutates protected geometry)
    if (!isCurrentlyLocked && hasOwn(changes, "locked") && changes.locked === true) {
      return PROTECTED_FIELDS_BY_DOC.Token.some((field) => hasOwn(changes, field));
    }
  }

  const protectedFields = PROTECTED_FIELDS_BY_DOC[documentName] || [];
  return protectedFields.some((field) => hasOwn(changes, field));
}

/**
 * Determine whether a manual `preDelete<DocumentName>` call on an actively linked Prefab member
 * should be blocked.
 *
 * @param {string} documentName
 * @param {object} doc
 * @param {object} [options] - Foundry database delete options
 * @returns {boolean} true if the deletion should be blocked
 */
export function shouldBlockLinkedMemberDelete(documentName, doc, options = {}) {
  if (isTrustedAutomationOrUndo(options)) return false;
  // Unlocked linked Tokens can be freely deleted (e.g. defeated monsters) without unlinking the Prefab
  if (documentName === "Token" && !doc?.locked) {
    return false;
  }
  return true;
}
