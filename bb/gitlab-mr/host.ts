import { experimental_defineHostEntry } from '@get-bb/plugin-sdk/host';
import { worker } from './contract';
import { details, discover, inspectCheckout } from './gitlab';

export default experimental_defineHostEntry({
  contract: worker,
  handlers: {
    checkout: (input, { signal }) => inspectCheckout(input, signal),
    discover: (input, { signal }) => discover(input, signal),
    details: ({ mr }, { signal }) => details(mr, signal),
  },
});
