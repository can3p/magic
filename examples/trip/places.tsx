/** @jsxImportSource preact */
import { Button, Checkbox, collection, dataset, List, query, Row, Stack, Text } from "magic";

// `places` is bundled data (data/places/); `wishlist` is the user's own marks on it, keyed by place id.
dataset("places");
export const wishlist = collection<{ wanted: boolean }>("wishlist", { of: "places" });

type Place = { id: string; name: string; country: string; wanted: number | null };

// Places joined with the user's marks. A place the dataset later drops stays in the wishlist as an orphan.
const rows = query<Place>(
  `SELECT p.id, p.name, p.country, json_extract(w.doc, '$.wanted') AS wanted
   FROM places p LEFT JOIN wishlist w ON w.id = p.id
   ORDER BY p.country, p.name`,
);

export function Places() {
  const orphans = wishlist.orphans.value;
  return (
    <Stack>
      <List
        label="Places"
        items={rows.value}
        empty="Loading places…"
        render={(p) => (
          <Row>
            <Checkbox
              label={`${p.name}, ${p.country}`}
              checked={p.wanted === 1}
              onChange={(wanted) => wishlist.put(p.id, { wanted })}
            />
          </Row>
        )}
      />
      {orphans.length > 0 ? (
        <Stack>
          <Text muted>{`No longer in the places list: ${orphans.join(", ")}`}</Text>
          <List
            items={orphans}
            render={(id) => <Button onClick={() => wishlist.remove(id)}>{`Forget ${id}`}</Button>}
          />
        </Stack>
      ) : null}
    </Stack>
  );
}
