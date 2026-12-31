/** Receive, opened to its addresses: past what a wallet with no way back is told there first. */
import { fireEvent, screen } from './render.js';

export function openReceive(): void {
  fireEvent.click(screen.getByText('Receive'));
  const anyway = screen.queryByRole('button', { name: 'Show my address anyway' });
  if (anyway !== null) fireEvent.click(anyway);
}
