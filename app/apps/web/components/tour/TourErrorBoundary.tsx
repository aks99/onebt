"use client";
import React from "react";

interface TourErrorBoundaryProps {
  onError: () => void;
  children: React.ReactNode;
}

interface TourErrorBoundaryState {
  hasError: boolean;
}

// Review #17: if the overlay throws during render, clean up inert and body.touring immediately
// so the member is never stranded on a locked page.
export class TourErrorBoundary extends React.Component<
  TourErrorBoundaryProps,
  TourErrorBoundaryState
> {
  state: TourErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): TourErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render(): React.ReactNode {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}
