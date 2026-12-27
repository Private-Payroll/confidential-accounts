import type { ReactNode } from 'react';
import { Item, ItemContent, ItemDescription, ItemTitle } from 'vaults-ui';

/**
 * A record's details in a panel, one to a line, a long value wrapped and never cut short. Kept apart from the parts every
 * page shares, so the item is loaded only with the pages whose panels show details.
 */
export function Details({ rows }: { rows: readonly (readonly [label: string, value: ReactNode])[] }) {
  return (
    <div className="flex flex-col" data-details>
      {rows.map(([label, value]) => (
        <Item key={label} size="sm" className="flex-nowrap px-0">
          <ItemContent>
            <ItemDescription>{label}</ItemDescription>
          </ItemContent>
          <ItemContent className="items-end text-end">
            <ItemTitle className="line-clamp-none wrap-anywhere">{value}</ItemTitle>
          </ItemContent>
        </Item>
      ))}
    </div>
  );
}
