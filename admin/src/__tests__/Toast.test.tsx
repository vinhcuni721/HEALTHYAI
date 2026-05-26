import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import Toast from '../components/Toast';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Toast', () => {
  let container: HTMLDivElement;
  let root: Root;

  const defaultProps = {
    message: 'Test message',
    type: 'success' as const,
    onClose: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.useRealTimers();
  });

  const renderToast = () => {
    act(() => {
      root.render(<Toast {...defaultProps} />);
    });
  };

  it('renders message correctly', () => {
    renderToast();
    expect(container.textContent).toContain('Test message');
  });

  it('applies correct type class', () => {
    renderToast();
    expect(container.querySelector('.toast')).toHaveClass('toast-success');
  });

  it('calls onClose when close button is clicked', () => {
    renderToast();
    const closeButton = container.querySelector('button');
    act(() => {
      closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });

  it('auto closes after 3.5 seconds', () => {
    jest.useFakeTimers();
    renderToast();
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(3500);
    });
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });
});
