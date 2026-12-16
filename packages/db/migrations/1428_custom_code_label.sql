-- funnels.custom_code covers only head / body code (the site's, a funnel's and a page's tracking code: scripts and
-- tags), enforced by app.guard_custom_code. CSS never needed it: page custom CSS, element CSS and a booking block's
-- look are plain styles, checked when saved (docs/FUNNELS.md "What the custom code permission covers"). The old
-- label, "Custom JS/CSS on pages", said otherwise.
UPDATE public.permissions SET label = 'Custom code on pages (head/body scripts)' WHERE key = 'funnels.custom_code';
