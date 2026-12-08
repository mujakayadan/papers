# Standalone Research Papers

Monorepo of standalone research manuscripts by **Muja Kayadan**, structured for automatic discovery and publishing by [`mujakayadan/blog`](https://github.com/mujakayadan/blog).

## Repository Layout

```text
papers/
├── .github/workflows/notify-blog.yml   # Dispatches paper-updated to mujakayadan/blog on papers/** push
├── papers/
│   ├── antarctica-mu-hypothesis/       # main.tex, sections/, refs.bib, figures/, main.pdf, meta.json
│   ├── foliation-light-5d-sfed/        # main.tex, refs.bib, figures/, main.pdf, meta.json
│   └── foliation-unification-11d/      # main.tex, refs.bib, figures/, main.pdf, meta.json
├── .gitignore
└── README.md
```

## Adding a Paper

1. Create `papers/<slug>/` containing `main.tex`, `refs.bib`, `figures/`, compiled `main.pdf`, and `meta.json`.
2. `meta.json` specifies `slug`, `kind`, `title`, `date`, `authors`, `tags`, `repoUrl`, and `bibtexKey`.
3. Push to `main`; GitHub Actions automatically notifies `mujakayadan/blog` to rebuild and deploy.
