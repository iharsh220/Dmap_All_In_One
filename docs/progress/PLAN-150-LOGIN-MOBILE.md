# Item 150: sign-in page on phones with the art panel of the PC

Built in 0.105.1 (2026-12-22). No database change, no patch. CSS only.

User request (2026-12-22): "PC me jo side par dikh raha hai, aisa kuch mobile par nahi dikha sakte? Awesome look ke saath?"

## Before
On phones (768 px and less) the purple art panel (D-Map, "Ask for creative work and follow it in one place.", 3 features) was hidden: only the form showed.

## Now (phones and small tablets)
v2 after "maza nahi aa raha, 2no merge hone chahiye"; v3 after "background proper hai, card white hi karo, content screen ke bahar ja raha usko proper karo".
- One purple scene for the whole screen: two soft aurora lights (violet and pink) drift slowly behind everything, with the two circles of the PC panel.
- On top: D-Map brand, the headline (white to light pink), one line of text, and the 3 features as glass chips. The chips wrap to a second line when the screen is narrow.
- The form is a white card with rounded corners and a deep shadow on the purple scene. It rises in softly. Fields, buttons and links are the normal ones of the app.
- Nothing is wider than the screen: the page column may shrink (before, the one-row chips made the page wider than the phone and cut the content).
- The D-Map logo inside the card is hidden on phones (the top shows it). The copyright line stays on the PC only.
- Short phones (700 px high or less): the line of text is hidden and the headline is smaller, so the form stays in view.
- No motion when the phone asks for reduced motion. The notch / home bar areas are kept free.
- Same look on Sign up, Forgot password, Set password and Change password. The PC layout is unchanged.

## Files
`frontend/assets/css/theme.css` (new phone block), `frontend/assets/css/app.css` (the rule that hid the panel removed).

## Tests
CSS only: no API test needed. Not opened in a browser (user tests): please check on a phone (also a small one) and in dark mode.
