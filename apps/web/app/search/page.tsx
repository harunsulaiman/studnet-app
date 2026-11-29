'use client';

import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import '@/app/ui.css';
import { searchAll, type SearchResult } from '@/lib/api';

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);

  const run = async (value: string) => {
    if (!value.trim()) return;
    setResult(await searchAll(value));
  };

  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get('q') ?? '';
    if (!initial) return;
    setQuery(initial);
    void run(initial);
  }, []);

  return (
    <div className="page">
      <h1 className="section-title">Search</h1>
      <form className="chat-search" onSubmit={(event) => { event.preventDefault(); void run(query); }}>
        <Search size={16} />
        <input aria-label="Search studNet" placeholder="People, posts, courses, opportunities" value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="submit" className="btn btn-primary btn-sm">Search</button>
      </form>
      {result && (
        <div className="search-summary">Found {result.people.length} people, {result.posts.length} posts, {result.opportunities.length} opportunities and {result.resources.length} resources.</div>
      )}
      {result?.posts.map((post) => <article key={post.id} className="card card-pad"><strong>{post.authorName}</strong><p>{post.body}</p></article>)}
      {result?.resources.map((item) => <article key={item.id} className="card card-pad"><strong>{item.title}</strong><p>{item.courseCode} · {item.type}</p></article>)}
    </div>
  );
}
