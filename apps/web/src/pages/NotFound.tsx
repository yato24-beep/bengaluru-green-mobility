import { Link } from 'react-router-dom';
import { Header } from '../components/Header';

export function NotFoundPage() {
  return (
    <div className="min-h-[100dvh] bg-bg">
      <Header />
      <main className="mx-auto flex max-w-xl flex-col justify-center px-4 pt-32">
        <p className="label">404</p>
        <h1 className="mt-2 text-3xl">This path goes nowhere</h1>
        <p className="mt-2 text-muted">
          The page you asked for does not exist. The planner still works.
        </p>
        <div className="mt-4 flex gap-2">
          <Link to="/" className="btn btn-primary">
            Back to the planner
          </Link>
        </div>
      </main>
    </div>
  );
}
