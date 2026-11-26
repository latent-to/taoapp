# TradingView Chart Storage Implementation

This implementation provides persistent storage for TradingView charts, allowing users to save and load their chart layouts, drawings, indicators, and templates.

## Features

- **Chart Layouts**: Save complete chart configurations including indicators, drawings, and settings
- **Indicator Templates**: Save and reuse technical indicator configurations
- **Drawing Templates**: Save drawing tool styles and properties
- **Drawings**: Optionally save drawings separately from chart layouts
- **Wallet-based User ID**: Uses connected wallet address as unique identifier for user data

## How It Works

### Frontend Integration

The `TradingViewOHLCChart` component has been configured to:

1. **Enable Save/Load Features**: The `header_saveload` feature is now enabled, showing save/load buttons in the chart toolbar
2. **Use Wallet Address as User ID**: Connected wallet address is used as the unique user identifier
3. **Storage Configuration**: Points to your API endpoint at `/api/beta/charts_storage_api_version`

### Backend API

The backend implements the TradingView REST API specification with these endpoints:

#### Chart Layouts

- `GET /api/beta/charts_storage_api_version/charts` - List saved charts
- `POST /api/beta/charts_storage_api_version/charts` - Save new chart
- `GET /api/beta/charts_storage_api_version/charts/{id}` - Load specific chart
- `DELETE /api/beta/charts_storage_api_version/charts/{id}` - Delete chart

#### Indicator Templates

- `GET /api/beta/charts_storage_api_version/study_templates` - List templates
- `POST /api/beta/charts_storage_api_version/study_templates` - Save template
- `GET /api/beta/charts_storage_api_version/study_templates/{id}` - Load template
- `DELETE /api/beta/charts_storage_api_version/study_templates/{id}` - Delete template

#### Drawing Templates

- `GET /api/beta/charts_storage_api_version/drawing_templates` - List templates
- `POST /api/beta/charts_storage_api_version/drawing_templates` - Save template
- `GET /api/beta/charts_storage_api_version/drawing_templates/{id}` - Load template
- `DELETE /api/beta/charts_storage_api_version/drawing_templates/{id}` - Delete template

#### Drawings (Separate Storage)

- `GET /api/beta/charts_storage_api_version/drawings` - List drawings
- `POST /api/beta/charts_storage_api_version/drawings` - Save drawing
- `GET /api/beta/charts_storage_api_version/drawings/{id}` - Load drawing
- `DELETE /api/beta/charts_storage_api_version/drawings/{id}` - Delete drawing

### Database Storage

Data is stored in ClickHouse tables:

- `tradingview_charts` - Chart layouts
- `tradingview_study_templates` - Indicator templates
- `tradingview_drawing_templates` - Drawing templates
- `tradingview_drawings` - Individual drawings

Each table includes:

- `id` - Unique identifier
- `client_id` - Application identifier
- `user_id` - Wallet address
- `name` - User-defined name
- `symbol` - Associated symbol
- `resolution` - Time resolution
- `content` - JSON chart data
- `timestamp` - Save timestamp
- `created_at` - Database timestamp

## User Experience

### For Users With Connected Wallets

1. **Personal Storage**: Each wallet address gets private storage
2. **Persistent Charts**: Charts are saved across browser sessions and devices
3. **Easy Access**: Save/Load buttons appear in the chart toolbar
4. **Organized Management**: Charts are listed with names and timestamps

### For Anonymous Users

1. **Temporary Storage**: Uses "anonymous" as user ID
2. **Shared Access**: All anonymous users share the same storage space
3. **Limited Persistence**: Data may be cleaned up periodically

## Usage

### Saving Charts

1. Set up your chart with indicators, drawings, and preferred settings
2. Click the "Save Layout" button in the chart toolbar
3. Enter a name for your chart layout
4. Click "Save"

### Loading Charts

1. Click the "Load Layout" button in the chart toolbar
2. Select from your saved chart layouts
3. The chart will be restored with all your settings

### Indicator Templates

1. Add and configure indicators on your chart
2. Go to the "Indicator Templates" button in the toolbar
3. Click "Save Template" to save the current indicator setup
4. Use "Load Template" to apply saved indicator configurations to new charts

### Drawing Templates

1. Create a drawing with your preferred styling
2. Click the "Templates" button on the drawing toolbar
3. Save the drawing style as a template
4. Apply the template to new drawings

## Security and Privacy

- **User Isolation**: Each wallet address has completely isolated storage
- **Client Isolation**: Different applications using the same storage are isolated by client_id
- **No Public Access**: Charts are only accessible to the wallet owner
- **Secure Identification**: Wallet addresses provide cryptographic user identification

## Technical Details

### Storage Approach

This implementation uses the TradingView REST API approach, which:

- Supports chart layouts, indicator templates, and drawing templates
- Provides simple HTTP endpoints for save/load operations
- Integrates seamlessly with TradingView's built-in UI
- Scales well with database storage

### Database Schema

The ClickHouse tables are auto-created on first use with optimized:

- **Partitioning**: By client_id and user_id for efficient querying
- **Ordering**: Optimized for common access patterns
- **Indexing**: Fast lookups by ID and user combinations

### Configuration

The chart widget is configured with:

- `charts_storage_url`: Your API base URL
- `charts_storage_api_version`: "1.1" for full feature support
- `client_id`: Application identifier (defaults to window.location.origin)
- `user_id`: Connected wallet address (or "anonymous")

## Troubleshooting

### Charts Not Saving

- Check wallet connection
- Verify API endpoint is accessible
- Check browser console for errors
- Ensure ClickHouse database is running

### Charts Not Loading

- Verify the chart ID exists in the database
- Check user_id matches the connected wallet
- Confirm API endpoint is responding correctly

### Performance Issues

- Monitor ClickHouse query performance
- Consider adding indexes for heavy usage
- Implement caching if needed for frequently accessed charts
