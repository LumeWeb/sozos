/**
 * The only class rules index.css is allowed to hold, each with the reason it
 * cannot be a utility. Read by both stylesheet guards: one checks that the
 * stylesheet has no rules outside this list, the other that markup does not ask
 * for a class Tailwind never emits. These are the exceptions.
 *
 * A class in this file is art or a theme root. Everything else a person sees is
 * utilities in the markup, where it can be found by grepping the component that
 * owns it. The list is checked in both directions: a rule that stops being used
 * has to leave, or the next reader cannot tell art from leftover.
 */
export const ARTWORK_CLASSES = new Map([
  // The welcome page's folder is drawn with ::before/::after rings and a glyph.
  // Artwork: writing it as utilities would be worse to read, and it is not a control,
  // so it cannot borrow a primitive.
  ['illustration', 'Welcome illustration: painted frame, rings, arrow glyph'],
  ['folder', 'The drawn folder inside .illustration'],
  // Themes are switched on the root element; nothing else selects by it.
  ['dark', 'Theme root: dark token overrides']
])
