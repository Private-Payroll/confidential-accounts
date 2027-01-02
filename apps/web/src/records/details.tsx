import type { ReactNode } from 'react';
import { Item, ItemContent, ItemDescription, ItemTitle } from 'vaults-ui';

/**
 * Shows a record's details in a panel, one to a line. A long value wraps and is never cut. It has a file of its own so
 * only the pages whose panels show details load the item it uses.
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
