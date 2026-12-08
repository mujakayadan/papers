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

## Zenodo DOI Publishing

Use [`scripts/publish-zenodo.ps1`](scripts/publish-zenodo.ps1) to mint a pre-reserved DOI, stamp it into `meta.json` and `main.tex`, recompile `main.pdf`, and publish to Zenodo (requires `ZENODO_TOKEN`):

```powershell
# Dry-run on sandbox
.\scripts\publish-zenodo.ps1 -PaperDir .\papers\antarctica-mu-hypothesis -Sandbox -DryRun

# Publish to Zenodo
.\scripts\publish-zenodo.ps1 -PaperDir .\papers\antarctica-mu-hypothesis
```

[`scripts/publish-all-existing.ps1`](scripts/publish-all-existing.ps1) batch-publishes all 8 unpublished papers across the workspace (skipping `egg-sexing/papers/paper1`, which already has DOI `10.1038/s41598-023-27772-4`).
