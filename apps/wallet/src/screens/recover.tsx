/** Getting a wallet back: from its words or its pieces, then its new passkey, then what came back. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger, useText } from 'vaults-ui';

import type { RegistryFinder } from '../chain/private-registry-on-chain.js';
import { useSession } from '../session.js';
import { ArrivingHere } from './arriving-here.js';
import { CameBackHere } from './came-back.js';
import { liveFind } from './companies-found-again.js';
import { RecoverFromPieces } from './recover-from-pieces.js';
import { RecoverFromWords } from './recover-from-words.js';

export function Recover({ find = liveFind }: { readonly find?: RegistryFinder } = {}): ReactNode {
  const say = useText();
  const { arriving, cameBack, recovery } = useSession();
  // Pieces gathered before are what a person comes back to this screen for.
  const [way, setWay] = useState(recovery === null ? 'words' : 'pieces');
  if (arriving !== null) return <ArrivingHere arriving={arriving} />;
  if (cameBack !== null) return <CameBackHere cameBack={cameBack} find={find} />;
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('recover.title')}</h1>
      <Tabs value={way} onValueChange={setWay}>
        <TabsList>
          <TabsTrigger value="words">{say('recover.by-words')}</TabsTrigger>
          <TabsTrigger value="pieces">{say('recover.by-pieces')}</TabsTrigger>
        </TabsList>
        <TabsContent value="words" className="pt-4">
          <RecoverFromWords />
        </TabsContent>
        <TabsContent value="pieces" className="pt-4">
          <RecoverFromPieces />
        </TabsContent>
      </Tabs>
    </div>
  );
}
