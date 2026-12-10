// The light form's dial-code table (scripts/build-form-lite.mjs builds the same one), for tests.
import meta from "libphonenumber-js/metadata.min.json";

const countries = (meta as { countries: Record<string, [string]> }).countries;
export default Object.fromEntries(Object.entries(countries).map(([code, c]) => [code, c[0]]));
