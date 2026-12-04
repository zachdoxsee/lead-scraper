/** One business found by a search, before its website is read. */
export type Business = {
  source: "osm" | "google";
  /** "node/123" for OpenStreetMap, the place_id for Google. */
  sourceId: string;
  /** Opens the business on OpenStreetMap or Google Maps. */
  mapsLink: string;
  /** The website the source lists, if any (read later, never trusted blindly). */
  website: string | null;
  /**
   * What OpenStreetMap says (kept: its licence allows it, with credit).
   * Google's equivalents are never kept: its terms allow only the place_id.
   */
  osm?: { name: string; phone: string | null; email: string | null; address: string | null };
  /** Used for filtering only. For Google these are never written out. */
  facts: {
    rating: number | null;
    reviews: number | null;
    operational: boolean;
    /** Has a street address customers visit. null when the source doesn't say. */
    storefront: boolean | null;
    types: string[];
  };
};

export type BBox = { south: number; west: number; north: number; east: number };

export type Area = {
  /** What the search file said, like "Austin, TX". */
  query: string;
  /** What it was taken to mean, like "Austin, Travis County, Texas, United States". */
  label: string;
  /** ISO 3166-1 alpha-2, upper case, like "US". */
  country: string | null;
  bbox: BBox;
  /** The OSM relation for the boundary, when there is one: searches then follow the real border. */
  osmRelation: number | null;
};
