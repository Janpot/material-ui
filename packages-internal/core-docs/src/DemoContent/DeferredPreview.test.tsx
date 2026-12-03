import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { act, createRenderer, isJsdom, screen, waitFor } from '@mui/internal-test-utils';
import { DeferredPreview, DeferredPreviewProvider } from './DeferredPreview';

function Demo(props: { id: string; height?: number }) {
  return <div data-testid={props.id} style={{ height: props.height ?? 100 }} />;
}

// Mounts the previews after the provider has hydrated, like a client-side navigation does.
function Navigation(props: { children: React.ReactNode }) {
  const [navigated, setNavigated] = React.useState(false);
  React.useEffect(() => {
    // Intentional: simulates content mounted after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNavigated(true);
  }, []);
  return navigated ? props.children : null;
}

describe('DeferredPreview', () => {
  const { render, renderToString } = createRenderer();

  it('renders the preview immediately without a provider', () => {
    render(
      <DeferredPreview>
        <Demo id="demo" />
      </DeferredPreview>,
    );
    expect(screen.getByTestId('demo')).not.to.equal(null);
  });

  it('renders previews present during hydration immediately', () => {
    const { container, hydrate } = renderToString(
      <DeferredPreviewProvider>
        <div style={{ height: 5000 }} />
        <DeferredPreview>
          <Demo id="demo" />
        </DeferredPreview>
      </DeferredPreviewProvider>,
    );
    expect(container.querySelector('[data-testid="demo"]')).not.to.equal(null);
    hydrate();
    expect(screen.getByTestId('demo')).not.to.equal(null);
    expect(document.querySelector('[data-deferred-preview]')).to.equal(null);
  });

  it.skipIf(isJsdom())(
    'defers offscreen previews mounted after hydration and reveals them later',
    async () => {
      render(
        <DeferredPreviewProvider placeholderHeight={250}>
          <Navigation>
            <div style={{ height: 5000 }} />
            <DeferredPreview>
              <Demo id="first" />
            </DeferredPreview>
            <DeferredPreview>
              <Demo id="second" />
            </DeferredPreview>
          </Navigation>
        </DeferredPreviewProvider>,
      );

      const placeholders = document.querySelectorAll<HTMLElement>('[data-deferred-preview]');
      expect(placeholders.length).to.equal(2);
      expect(placeholders[0].getBoundingClientRect().height).to.equal(250);
      expect(screen.queryByTestId('first')).to.equal(null);

      await waitFor(() => {
        expect(screen.queryByTestId('second')).not.to.equal(null);
      });
      expect(screen.queryByTestId('first')).not.to.equal(null);
      expect(document.querySelectorAll('[data-deferred-preview]').length).to.equal(0);
    },
  );

  it.skipIf(isJsdom())('reveals previews in document order, one per task', async () => {
    const order: string[] = [];
    function Recorder(props: { id: string }) {
      React.useEffect(() => {
        order.push(props.id);
      }, [props.id]);
      return <Demo id={props.id} />;
    }
    render(
      <DeferredPreviewProvider>
        <Navigation>
          <div style={{ height: 5000 }} />
          {['a', 'b', 'c'].map((id) => (
            <DeferredPreview key={id}>
              <Recorder id={id} />
            </DeferredPreview>
          ))}
        </Navigation>
      </DeferredPreviewProvider>,
    );

    await waitFor(() => {
      // StrictMode runs effects twice, so compare first occurrences.
      expect([...new Set(order)]).to.deep.equal(['a', 'b', 'c']);
    });
  });

  it.skipIf(isJsdom())(
    'never paints a placeholder for previews already in the viewport',
    async () => {
      let placeholdersAtFirstPaint = -1;
      function PaintProbe() {
        React.useEffect(() => {
          requestAnimationFrame(() => {
            placeholdersAtFirstPaint = document.querySelectorAll('[data-deferred-preview]').length;
          });
        }, []);
        return null;
      }
      render(
        <DeferredPreviewProvider>
          <Navigation>
            <PaintProbe />
            <DeferredPreview>
              <Demo id="visible" />
            </DeferredPreview>
          </Navigation>
        </DeferredPreviewProvider>,
      );

      expect(screen.getByTestId('visible')).not.to.equal(null);
      await act(async () => {
        await new Promise((resolve) => {
          requestAnimationFrame(resolve);
        });
      });
      expect(placeholdersAtFirstPaint).to.equal(0);
    },
  );
});
